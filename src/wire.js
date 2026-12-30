import protobuf from 'protobufjs/minimal.js';

// Field numbers match the AnyList protocol documented in the upstream clients.
// Embedded item messages travel as bytes so deletion can forward the full item.
const schema = {
  UserData: { fields: {
    lists: { type: 'ListResponse', id: 1 }, settings: { type: 'Settings', id: 9 },
  } },
  Settings: { fields: { entries: { rule: 'repeated', type: 'Setting', id: 2 } } },
  Setting: { fields: {
    listId: { type: 'string', id: 3 }, groupId: { type: 'string', id: 27 },
  } },
  ListResponse: { fields: {
    newLists: { rule: 'repeated', type: 'List', id: 1 },
    contexts: { rule: 'repeated', type: 'Context', id: 6 },
  } },
  Context: { fields: {
    listId: { type: 'string', id: 1 },
    groups: { rule: 'repeated', type: 'GroupResponse', id: 7 },
    rules: { rule: 'repeated', type: 'Rule', id: 13 },
  } },
  GroupResponse: { fields: { group: { type: 'Group', id: 1 } } },
  Group: { fields: {
    id: { type: 'string', id: 1 }, categories: { rule: 'repeated', type: 'Category', id: 5 },
  } },
  Category: { fields: {
    id: { type: 'string', id: 1 }, name: { type: 'string', id: 5 }, system: { type: 'string', id: 7 },
  } },
  Rule: { fields: {
    groupId: { type: 'string', id: 4 }, name: { type: 'string', id: 5 }, categoryId: { type: 'string', id: 6 },
  } },
  Assignment: { fields: {
    id: { type: 'string', id: 1 }, groupId: { type: 'string', id: 2 }, categoryId: { type: 'string', id: 3 },
  } },
  List: { fields: {
    identifier: { type: 'string', id: 1 },
    name: { type: 'string', id: 3 },
    items: { rule: 'repeated', type: 'bytes', id: 4 },
    newListItemPosition: { type: 'int32', id: 18 },
  } },
  Item: { fields: {
    identifier: { type: 'string', id: 1 }, listId: { type: 'string', id: 3 },
    name: { type: 'string', id: 4 }, details: { type: 'string', id: 5 },
    checked: { type: 'bool', id: 6 }, userId: { type: 'string', id: 12 },
    category: { type: 'string', id: 11 }, categoryMatchId: { type: 'string', id: 13 },
    assignments: { type: 'Assignment', rule: 'repeated', id: 20 },
    deprecatedQuantity: { type: 'string', id: 18 }, quantityPb: { type: 'Quantity', id: 21 },
  } },
  Quantity: { fields: {
    amount: { type: 'string', id: 1 }, unit: { type: 'string', id: 2 },
    rawQuantity: { type: 'string', id: 3 },
  } },
  Metadata: { fields: {
    operationId: { type: 'string', id: 1 }, handlerId: { type: 'string', id: 2 },
    userId: { type: 'string', id: 3 },
  } },
  Operation: { fields: {
    metadata: { type: 'Metadata', id: 1 }, listId: { type: 'string', id: 2 },
    listItemId: { type: 'string', id: 3 }, updatedValue: { type: 'string', id: 4 },
    originalValue: { type: 'string', id: 5 }, listItem: { type: 'bytes', id: 6 },
    list: { type: 'List', id: 7 },
  } },
  Operations: { fields: { operations: { rule: 'repeated', type: 'Operation', id: 1 } } },
};

const fieldsByNumber = Object.fromEntries(Object.entries(schema).map(([type, { fields }]) => [
  type, new Map(Object.entries(fields).map(([name, field]) => [field.id, { name, ...field }])),
]));
const scalarWireTypes = { string: 2, bytes: 2, int32: 0, bool: 0 };

// The minimal runtime avoids generating JavaScript at runtime in hosted Workers.
function encode(type, data) {
  const writer = protobuf.Writer.create();
  for (const [name, field] of Object.entries(schema[type].fields)) {
    if (data[name] === undefined) continue;
    const values = field.rule === 'repeated' ? data[name] : [data[name]];
    const wireType = scalarWireTypes[field.type];
    for (const value of values) {
      writer.uint32((field.id << 3) | (wireType ?? 2));
      if (wireType === undefined) writer.bytes(encode(field.type, value));
      else writer[field.type](value);
    }
  }
  return writer.finish();
}

function decode(type, bytes) {
  const reader = protobuf.Reader.create(bytes);
  const fields = fieldsByNumber[type];
  const result = {};
  for (const { name, rule, type: fieldType } of fields.values()) {
    if (rule === 'repeated') result[name] = [];
    else if (fieldType === 'string') result[name] = '';
    else if (fieldType === 'bool') result[name] = false;
    else if (fieldType === 'int32') result[name] = 0;
  }
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    const field = fields.get(tag >>> 3);
    const wireType = tag & 7;
    if (!field || wireType !== (scalarWireTypes[field.type] ?? 2)) {
      reader.skipType(wireType);
      continue;
    }
    const value = scalarWireTypes[field.type] === undefined
      ? decode(field.type, reader.bytes())
      : reader[field.type]();
    if (field.rule === 'repeated') result[field.name].push(value);
    else result[field.name] = value;
  }
  return result;
}

function codec(type) {
  return { encode: (data) => encode(type, data), decode: (bytes) => decode(type, bytes) };
}

export const UserData = codec('UserData');
export const Item = codec('Item');
export const Operations = codec('Operations');
