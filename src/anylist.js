import { Item, Operations, UserData } from './wire.js';
import { encodeQuantity, quantityMatches } from './quantity.js';
import { categoryContext, categorize, itemCategory, categoryName } from './categories.js';

const origin = 'https://www.anylist.com';
const updatePath = '/data/shopping-lists/update';
const id = () => crypto.randomUUID().replaceAll('-', '');

export class ToolError extends Error {}
class RateLimitError extends ToolError {}

function multipart(fields) {
  const boundary = `AnyListMCP${id()}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n`);
    parts.push(value, '\r\n');
  }
  parts.push(`--${boundary}--\r\n`);
  return { body: new Blob(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

function encodeItem(item) {
  return Item.encode(item);
}

export function itemView(item) {
  const quantity = item.quantityPb;
  const formattedQuantity = [quantity?.amount, quantity?.unit].filter(Boolean).join(' ');
  return {
    id: item.identifier,
    name: item.name,
    quantity: quantity?.rawQuantity || formattedQuantity || item.deprecatedQuantity,
    notes: item.details,
    ...(item.categoryName ? { category: item.categoryName } : {}),
    checked: item.checked,
  };
}

export class AnyList {
  #tail = Promise.resolve();
  #currentSession;

  constructor(fetcher = (...args) => fetch(...args), cache = {}) {
    this.fetcher = fetcher;
    this.cache = cache;
    cache.clientId ??= id();
    this.#currentSession = cache.session;
  }

  get #session() { return this.#currentSession; }
  set #session(session) {
    this.#currentSession = session;
    this.cache.session = session;
  }

  // Keep each fresh read, mutation, and readback together within this process.
  run(email, password, action) {
    if (!email?.trim() || !password) {
      throw new ToolError('Set ANYLIST_EMAIL and ANYLIST_PASSWORD in the runtime settings.');
    }
    const result = this.#tail.then(async () => {
      this.email = email.trim();
      this.password = password;
      try {
        return await action(this);
      } finally {
        this.email = undefined;
        this.password = undefined;
      }
    });
    this.#tail = result.catch(() => {});
    return result;
  }

  async #post(path, fields, token) {
    const checkLimit = () => {
      const seconds = Math.ceil((this.cache.retryAt - Date.now()) / 1000);
      if (seconds > 0) {
        throw new RateLimitError(`AnyList rate limit (HTTP 429). Wait at least ${seconds} seconds before another request.`);
      }
    };
    checkLimit();
    const headers = { 'X-AnyLeaf-API-Version': '3' };
    let body;
    if (fields) {
      const form = multipart(fields);
      body = form.body;
      headers['Content-Type'] = form.contentType;
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
      headers['X-AnyLeaf-Client-Identifier'] = this.cache.clientId;
    }

    let response;
    try {
      response = await this.fetcher(`${origin}${path}`, {
        method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw new ToolError('AnyList could not be reached.');
    }
    if (response.status === 429) {
      const hint = response.headers.get('Retry-After')?.trim();
      const now = Date.now();
      const until = /^\d+$/.test(hint) ? now + Number(hint) * 1000 : Date.parse(hint);
      const retryAt = Number.isFinite(until) && until > now ? until : now + 60_000;
      this.cache.retryAt = Math.max(this.cache.retryAt ?? 0, retryAt);
      checkLimit();
    }
    // Workers reject redirect: 'error'. Reject the response without following it.
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      throw new ToolError('AnyList returned an unexpected redirect.');
    }
    return response;
  }

  async #readSession(response, userId) {
    const data = await response.json().catch(() => null);
    const { access_token: access, refresh_token: refresh, user_id: user = userId } = data ?? {};
    if (![access, refresh, user].every((value) => typeof value === 'string' && value)) {
      throw new ToolError('AnyList returned an unrecognized sign-in response.');
    }
    return { access, refresh, user, email: this.email, password: this.password };
  }

  async #signIn() {
    const response = await this.#post('/auth/token', { email: this.email, password: this.password });
    if (!response.ok) {
      throw new ToolError(`AnyList sign-in failed (HTTP ${response.status}). Check your AnyList credentials.`);
    }
    this.#session = await this.#readSession(response);
  }

  async #prepareSession() {
    const session = this.#session;
    if (session?.email !== this.email || session?.password !== this.password) {
      this.#session = undefined;
      await this.#signIn();
    }
  }

  async #request(path, fields) {
    const session = this.#session;
    let response = await this.#post(path, fields, session.access);
    if (response.status === 401) {
      const refresh = await this.#post('/auth/token/refresh', { refresh_token: session.refresh });
      if (refresh.ok) {
        this.#session = await this.#readSession(refresh, session.user);
      } else if ([400, 401, 403].includes(refresh.status)) {
        await this.#signIn();
      } else {
        throw new ToolError(`AnyList session refresh failed (HTTP ${refresh.status}).`);
      }
      response = await this.#post(path, fields, this.#session.access);
    }
    if (!response.ok) {
      throw new ToolError(`AnyList returned HTTP ${response.status}.`);
    }
    return response;
  }

  async lists() {
    await this.#prepareSession();
    const response = await this.#request('/data/user-data/get');
    try {
      const { lists, settings } = UserData.decode(new Uint8Array(await response.arrayBuffer()));
      if (!lists) throw new Error();
      return await Promise.all(lists.newLists.filter((list) => list.identifier).map(async (list) => {
        const id = list.identifier;
        const context = lists.contexts.find((entry) => entry.listId === id);
        const selected = settings?.entries.find((entry) => entry.listId === id)?.groupId;
        const categories = await categoryContext(id, context, selected);
        const items = list.items.map((wire) => {
          const data = Item.decode(wire);
          const category = itemCategory(categories.selected, data);
          if (category) data.categoryName = categoryName(category);
          return { data, wire };
        });
        return { id, name: list.name, newListItemPosition: list.newListItemPosition, categories, items };
      }));
    } catch {
      throw new ToolError('AnyList returned an unrecognized list response.');
    }
  }

  async #writeMany(listId, operations, verify, description) {
    const operationsBytes = Operations.encode({ operations: operations.map(({ handler, ...fields }) => ({
      metadata: { operationId: id(), handlerId: handler, userId: this.#session.user },
      listId, ...fields,
    })) });
    try {
      await this.#request(updatePath, { operations: operationsBytes });
      const list = (await this.lists()).find((candidate) => candidate.id === listId);
      if (list && verify(list)) return list;
    } catch (error) {
      if (error instanceof RateLimitError) {
        throw new ToolError(`${error.message} The change may already have synced. Check the list before retrying and submit only missing changes.`);
      }
      // A timeout or failed readback does not establish whether a write committed.
    }
    throw new ToolError(`Could not verify ${description} in AnyList. Refresh the list before attempting the change again.`);
  }

  async #write(listId, itemId, operations, verified, description) {
    const find = (list) => list.items.find(({ data }) => data.identifier === itemId)?.data;
    const targeted = operations.map((operation) => ({ ...operation, listItemId: itemId }));
    return find(await this.#writeMany(listId, targeted, (list) => verified(find(list)), description));
  }

  async add(list, fields) {
    const [item] = await this.addMany(list, [fields]);
    return item;
  }

  async addMany(list, entries) {
    const items = await Promise.all(entries.map(async ({ name, quantity, notes, category }) => {
      const assigned = await categorize(list, name, category);
      if (!assigned) throw new ToolError('Unknown or ambiguous category. Check anylist_list_lists before adding items.');
      return {
        identifier: id(), listId: list.id, name, details: notes, checked: false, userId: this.#session.user,
        ...(quantity === undefined ? {} : encodeQuantity(quantity)), ...assigned,
      };
    }));
    const operations = items.map((item) => ({
      handler: 'add-shopping-list-item', listItemId: item.identifier, listItem: encodeItem(item),
      ...(list.newListItemPosition === 1 ? { list: { identifier: list.id, newListItemPosition: 1 } } : {}),
    }));
    if (list.newListItemPosition === 1) operations.reverse();
    const description = items.length === 1 ? 'the new item' : 'all new items';
    const saved = await this.#writeMany(list.id, operations, (fresh) => items.every((expected) => {
      const item = fresh.items.find(({ data }) => data.identifier === expected.identifier)?.data;
      return item?.name === expected.name && (!expected.quantityPb || quantityMatches(item, expected))
        && expected.assignments.every((assignment) => item.assignments.some((entry) =>
          entry.groupId === assignment.groupId && entry.categoryId === assignment.categoryId))
        && (expected.details === undefined || item.details === expected.details);
    }), description);
    return items.map((item) => saved.items.find(({ data }) => data.identifier === item.identifier).data);
  }

  async update(list, { data }, changes) {
    const itemId = data.identifier;
    const current = itemView(data);
    const operations = [];
    for (const [field, handler] of [
      ['name', 'set-list-item-name'], ['notes', 'set-list-item-details'],
    ]) {
      if (changes[field] !== undefined && changes[field] !== current[field]) {
        operations.push({ handler, updatedValue: changes[field], originalValue: current[field] });
      }
    }
    if (changes.checked !== undefined && changes.checked !== current.checked) {
      operations.push({ handler: 'set-list-item-checked', updatedValue: changes.checked ? 'y' : 'n' });
    }
    const quantityFields = changes.quantity === undefined ? undefined : encodeQuantity(changes.quantity);
    if (quantityFields && !quantityMatches(data, quantityFields)) {
      operations.push({ handler: 'set-list-item-quantity-v2', listItem: encodeItem({
        identifier: itemId, listId: list.id, ...quantityFields,
      }) });
    }
    if (!operations.length) return data;
    return this.#write(list.id, itemId, operations, (item) => {
      if (!item) return false;
      const actual = itemView(item);
      return Object.entries(changes).every(([key, value]) => (
        key === 'quantity' ? quantityMatches(item, quantityFields) : actual[key] === value
      ));
    }, 'the item update');
  }

  async remove(list, { data, wire }) {
    await this.#write(list.id, data.identifier, [{ handler: 'remove-shopping-list-item', listItem: wire }],
      (item) => !item, 'the item deletion');
  }
}
