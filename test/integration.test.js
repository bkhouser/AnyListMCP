import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { AnyList } from '../src/anylist.js';
import { encodeQuantity } from '../src/quantity.js';
import { callTool, toolList } from '../src/tools.js';
import { Item, Operations, UserData } from '../src/wire.js';
import worker from '../src/worker.js';

const env = {
  ANYLIST_EMAIL: 'example@example.test', ANYLIST_PASSWORD: 'example-password',
  ANYLIST_OWNER_EMAIL: 'owner@example.test',
};

function fixture(contexts = []) {
  const lists = [
    { identifier: 'groceries', name: 'Groceries', items: new Map() },
    { identifier: 'market', name: 'Market', items: new Map() },
  ];
  lists[0].items.set('milk', { identifier: 'milk', name: 'Milk', deprecatedQuantity: '2', checked: true });
  lists[1].items.set('milk', { identifier: 'milk', name: 'Milk', checked: false });
  let signInCount = 0;
  let refreshCount = 0;
  let nextAuthExpires = false;
  let dropWrite = false;
  let writeAttempts = 0;
  const written = [];
  return {
    expireToken() { nextAuthExpires = true; },
    dropWrite() { dropWrite = true; },
    counts() { return { signInCount, refreshCount, writeAttempts }; },
    written,
    async fetch(url, options) {
      assert.equal(new URL(url).origin, 'https://www.anylist.com');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers['X-AnyLeaf-API-Version'], '3');
      const route = new URL(url).pathname;
      if (route === '/auth/token') {
        signInCount++;
        assert.match(await options.body.text(), /name="password"\r\n\r\nexample-password\r\n/);
        return Response.json({ user_id: 'owner', access_token: 'token', refresh_token: 'refresh' });
      }
      if (route === '/auth/token/refresh') {
        refreshCount++;
        assert.match(await options.body.text(), /name="refresh_token"\r\n\r\nrefresh\r\n/);
        return Response.json({ access_token: 'updated-token', refresh_token: 'updated-refresh' });
      }
      assert.match(options.headers.Authorization, /^Bearer (updated-)?token$/);
      if (nextAuthExpires) {
        nextAuthExpires = false;
        return new Response(null, { status: 401 });
      }
      if (route === '/data/user-data/get') {
        return new Response(UserData.encode({ lists: { contexts, newLists: lists.map((list) => ({
          ...list, items: [...list.items.values()].map(Item.encode),
        })) } }));
      }

      assert.equal(route, '/data/shopping-lists/update');
      writeAttempts++;
      if (dropWrite) throw new Error('network interrupted');
      const wire = Buffer.from(await options.body.arrayBuffer());
      const headerEnd = wire.indexOf('\r\n\r\n');
      const boundary = options.headers['Content-Type'].split('boundary=')[1];
      assert.equal(wire.subarray(0, headerEnd).toString(),
        `--${boundary}\r\nContent-Disposition: form-data; name="operations"`);
      const end = wire.lastIndexOf(`\r\n--${boundary}--\r\n`);
      for (const op of Operations.decode(wire.subarray(headerEnd + 4, end)).operations) {
        assert.equal(op.metadata.userId, 'owner');
        written.push(op);
        const list = lists.find(({ identifier }) => identifier === op.listId);
        const current = list.items.get(op.listItemId);
        switch (op.metadata.handlerId) {
          case 'add-shopping-list-item': list.items.set(op.listItemId, Item.decode(op.listItem)); break;
          case 'set-list-item-name': current.name = op.updatedValue; break;
          case 'set-list-item-details': current.details = op.updatedValue; break;
          case 'set-list-item-checked': current.checked = op.updatedValue === 'y'; break;
          case 'set-list-item-quantity-v2': {
            const updated = Item.decode(op.listItem);
            current.quantityPb = updated.quantityPb;
            current.deprecatedQuantity = updated.deprecatedQuantity;
            break;
          }
          case 'remove-shopping-list-item':
            assert.equal(Item.decode(op.listItem).identifier, op.listItemId);
            list.items.delete(op.listItemId);
            break;
          default: assert.fail(`Unknown operation ${op.metadata.handlerId}`);
        }
      }
      return new Response();
    },
  };
}

test('discovers tools via Codex-compatible stdio and reports missing credentials', async (t) => {
  const client = new Client({ name: 'stdio-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../src/stdio.js', import.meta.url))],
    env: { ANYLIST_EMAIL: '', ANYLIST_PASSWORD: '' },
  });
  t.after(() => client.close());
  await client.connect(transport);
  assert.deepEqual((await client.listTools()).tools.map(({ name }) => name), toolList.map(({ name }) => name));
  const response = await client.callTool({ name: 'anylist_list_lists' });
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /ANYLIST_EMAIL/);
});

test('enforces hosted identity and checks the owner connection without exposing list data', async (t) => {
  const request = (method, headers, params) => new Request('https://example.test/mcp', {
    method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const discover = await worker.fetch(request('server/discover'), {});
  assert.deepEqual((await discover.json()).result.supportedVersions, ['2026-07-28']);
  const catalog = await worker.fetch(request('tools/list'), {});
  assert.equal((await catalog.json()).result.tools.length, 6);
  const params = { name: 'anylist_list_lists', arguments: {} };
  for (const headers of [{ Origin: 'https://other.test' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    const crossOrigin = await worker.fetch(request('tools/call', {
      ...headers, 'oai-authenticated-user-id': 'owner', 'oai-authenticated-user-email': env.ANYLIST_OWNER_EMAIL,
    }, params), env);
    assert.equal(crossOrigin.status, 403);
  }
  const denied = await worker.fetch(request('tools/call', {
    'oai-authenticated-user-id': 'other', 'oai-authenticated-user-email': 'other@example.test',
  }, params), env);
  assert.match((await denied.json()).result.content[0].text, /configured ChatGPT account only/);
  const missing = await worker.fetch(request('tools/call', {
    'oai-authenticated-user-id': 'owner', 'oai-authenticated-user-email': 'OWNER@example.test',
  }, params), { ANYLIST_OWNER_EMAIL: env.ANYLIST_OWNER_EMAIL });
  assert.match((await missing.json()).result.content[0].text, /ANYLIST_EMAIL/);

  const deniedConnectionCheck = await worker.fetch(new Request('https://example.test/connection-check', {
    method: 'POST', headers: {
      'oai-authenticated-user-id': 'owner', 'oai-authenticated-user-email': env.ANYLIST_OWNER_EMAIL,
      'Sec-Fetch-Site': 'cross-site',
    },
  }), env);
  assert.equal(deniedConnectionCheck.status, 403);

  t.mock.method(globalThis, 'fetch', fixture().fetch);
  const checkedConnection = await worker.fetch(new Request('https://example.test/connection-check', {
    method: 'POST', headers: {
      'oai-authenticated-user-id': 'owner', 'oai-authenticated-user-email': env.ANYLIST_OWNER_EMAIL,
      'Sec-Fetch-Site': 'same-origin',
    },
  }), env);
  const page = await checkedConnection.text();
  assert.match(page, /Connected to AnyList/);
  assert.doesNotMatch(page, /Groceries/);
});

test('searches, scopes writes to exact IDs, and verifies each item mutation', async () => {
  const transport = fixture();
  const client = new AnyList(transport.fetch);
  const call = (name, args) => callTool(`anylist_${name}`, args, client, env);
  const read = await call('list_items', { query: 'MILK', status: 'unchecked', limit: 1 });
  assert.equal(read.structuredContent.total, 1);
  assert.equal(read.structuredContent.items[0].list.id, 'market');
  transport.expireToken();

  const added = await call('add_item', { listId: 'groceries', name: 'Bread', quantity: '2', notes: 'sliced' });
  const { id: itemId } = added.structuredContent.item;
  assert.deepEqual(added.structuredContent.item, { id: itemId, name: 'Bread', quantity: '2', notes: 'sliced', checked: false });
  const changes = { name: 'Rye bread', quantity: '', notes: '', checked: true };
  const updated = await call('update_item', { listId: 'groceries', itemId, changes });
  assert.deepEqual(updated.structuredContent.item, { id: itemId, ...changes });
  assert.equal((await call('delete_item', { listId: 'market', itemId })).isError, true);
  assert.equal((await call('delete_item', { listId: 'groceries', itemId })).structuredContent.deletedItem.id, itemId);
  assert.equal((await call('list_items', { listId: 'groceries' })).structuredContent.total, 1);
  assert.deepEqual(transport.counts(), { signInCount: 1, refreshCount: 1, writeAttempts: 3 });
});

test('reports an uncertain write and never retries after a dropped connection', async () => {
  const transport = fixture();
  transport.dropWrite();
  const result = await callTool('anylist_add_item', { listId: 'groceries', name: 'Bread' }, new AnyList(transport.fetch), env);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Could not verify the new item/);
  assert.equal(transport.counts().writeAttempts, 1);
});

test('writes native quantity components and notes on add, update, and clear', async () => {
  const transport = fixture();
  const client = new AnyList(transport.fetch);
  const call = (name, args) => callTool(`anylist_${name}`, { listId: 'groceries', ...args }, client, env);
  const addNote = 'Blue label — café\nKeep cold';
  const added = await call('add_item', { name: 'Flour', quantity: '2 lb', notes: addNote });
  const itemId = added.structuredContent.item.id;
  const [add] = transport.written;
  assert.equal(add.metadata.handlerId, 'add-shopping-list-item');
  assert.deepEqual(Item.decode(add.listItem).quantityPb, { amount: '2', unit: 'lb', rawQuantity: '2 lb' });
  assert.equal(Item.decode(add.listItem).details, addNote);
  assert.equal(Item.decode(add.listItem).deprecatedQuantity, '2 lb');

  const updateNote = 'New “note” 🧺';
  const updated = await call('update_item', { itemId, changes: { quantity: '1 1/2 cups', notes: updateNote } });
  const [, details, quantity] = transport.written;
  assert.equal(details.metadata.handlerId, 'set-list-item-details');
  assert.equal(details.updatedValue, updateNote);
  assert.equal(quantity.metadata.handlerId, 'set-list-item-quantity-v2');
  assert.deepEqual(Item.decode(quantity.listItem).quantityPb,
    { amount: '1 1/2', unit: 'cups', rawQuantity: '1 1/2 cups' });
  assert.equal(Item.decode(quantity.listItem).deprecatedQuantity, '');
  assert.equal(updated.structuredContent.item.quantity, '1 1/2 cups');
  assert.equal(updated.structuredContent.item.notes, updateNote);

  const cleared = await call('update_item', { itemId, changes: { quantity: '', notes: '' } });
  assert.equal(cleared.structuredContent.item.quantity, '');
  assert.equal(cleared.structuredContent.item.notes, '');
  assert.deepEqual(Item.decode(transport.written.at(-1).listItem).quantityPb, { amount: '', unit: '', rawQuantity: '' });
});

test('repairs a same-text legacy item and preserves alternate quantity inputs', async () => {
  const transport = fixture();
  const client = new AnyList(transport.fetch);
  const update = (quantity) => callTool('anylist_update_item', {
    listId: 'groceries', itemId: 'milk', changes: { quantity },
  }, client, env);
  const repaired = await update('2');
  assert.equal(repaired.structuredContent.item.quantity, '2');
  assert.deepEqual(Item.decode(transport.written[0].listItem).quantityPb, { amount: '2', unit: '', rawQuantity: '2' });
  await update('2');
  assert.equal(transport.written.length, 1);

  assert.deepEqual(encodeQuantity('½kg').quantityPb, { amount: '½', unit: 'kg', rawQuantity: '½kg' });
  assert.deepEqual(encodeQuantity('2–3 bags').quantityPb, { amount: '2–3', unit: 'bags', rawQuantity: '2–3 bags' });
  assert.deepEqual(encodeQuantity('to taste').quantityPb, { rawQuantity: 'to taste' });
});

test('batches adds and pauses after a rate-limited readback without replaying writes', async () => {
  const transport = fixture();
  let reads = 0;
  const client = new AnyList((url, options) => {
    if (url.endsWith('/user-data/get') && ++reads === 4) {
      return new Response(null, { status: 429, headers: { 'Retry-After': '120' } });
    }
    return transport.fetch(url, options);
  });
  const items = [{ name: 'Ice', quantity: '2 bags' }, { name: 'Juice', notes: 'Apple' }];
  const add = (items) => callTool('anylist_add_items', { listId: 'market', items }, client, env);
  const result = await add(items);
  assert.equal(result.structuredContent.items[0].quantity, '2 bags');
  assert.equal(result.structuredContent.items[1].notes, 'Apple');
  assert.equal(transport.counts().writeAttempts, 1);
  assert.equal(reads, 2);
  const limited = await add([{ name: 'Cups' }]);
  assert.match(limited.content[0].text, /429.*120 seconds.*already have synced/);
  assert.equal((await add(items)).isError, true);
  assert.equal(reads, 4);
  assert.equal(transport.counts().writeAttempts, 2);
});

test('honors list rules, validates batch suggestions and verifies category readback', async () => {
  const transport = fixture([{
    listId: 'market',
    groups: [{ group: { id: 'g', categories: [
      { id: 'p', name: 'Produce', system: 'produce' }, { id: 'c', name: 'Farm stand' },
    ] } }],
    rules: [{ groupId: 'g', name: 'apples', categoryId: 'c' }],
  }]);
  const client = new AnyList(transport.fetch);
  const call = (name, args) => callTool('anylist_' + name, args, client, env);
  const lists = await call('list_lists', {});
  assert.deepEqual(lists.structuredContent.lists[1].categories, ['Produce', 'Farm stand']);
  const added = await call('add_items', { listId: 'market', items: [
    { name: 'Apples', category: 'Produce' }, { name: 'Bananas', category: 'Produce' },
  ] });
  assert.deepEqual(added.structuredContent.items.map((item) => item.category), ['Farm stand', 'Produce']);
  const repeat = await call('add_item', { listId: 'market', name: 'bananas' });
  assert.equal(repeat.structuredContent.item.category, 'Produce');
  const invalid = await call('add_items', { listId: 'market', items: [
    { name: 'Rice' }, { name: 'Fish', category: 'Unknown' },
  ] });
  assert.equal(invalid.isError, true);
  assert.equal(transport.counts().writeAttempts, 2);
});

test('rejects an upstream redirect without forwarding credentials', async () => {
  const client = new AnyList(async (url, options) => {
    assert.equal(url, 'https://www.anylist.com/auth/token');
    assert.equal(options.redirect, 'manual');
    return Response.redirect('https://example.test/');
  });
  const result = await callTool('anylist_list_lists', {}, client, env);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /unexpected redirect/);
});
