// AnyList uses UUIDv5 in these namespaces for category sets and item assignments.
async function uuid5(namespace, name) {
  const bytes = new TextEncoder().encode(name);
  const input = new Uint8Array(16 + bytes.length);
  input.set(namespace.match(/../g).map((pair) => parseInt(pair, 16)));
  input.set(bytes, 16);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', input), 0, 16);
  digest[6] = (digest[6] & 15) | 80;
  digest[8] = (digest[8] & 63) | 128;
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function categoryContext(listId, context, selectedId) {
  const groups = context?.groups.map(({ group }) => group).filter((g) => g?.id) ?? [];
  let selected = groups.find((group) => group.id === selectedId);
  if (!selected && groups.length > 1) {
    const preferred = await uuid5('f656a81f0e0a419aa45121f4f2eac51b', listId);
    selected = groups.find((group) => group.id === preferred);
  }
  return { groups, selected: selected ?? groups[0], rules: context?.rules ?? [] };
}

export function itemCategory(group, item) {
  if (!group) return undefined;
  const assignment = item.assignments.find((entry) => entry.groupId === group.id);
  return group.categories.find((category) => assignment
    ? category.id === assignment.categoryId
    : category.system && category.system === item.categoryMatchId);
}

export function categoryName(category) {
  return category.name || category.system;
}

export async function categorize(list, name, suggestion) {
  const { groups, selected, rules } = list.categories;
  const matches = suggestion ? (selected?.categories ?? []).filter((category) =>
    [categoryName(category), category.system].some((label) => label.toLowerCase() === suggestion.toLowerCase())) : [];
  if (suggestion && matches.length !== 1) return null;
  const result = { assignments: [] };
  for (const group of groups) {
    const rule = rules.find((entry) => entry.groupId === group.id && entry.name.toLowerCase() === name.toLowerCase());
    let category = group.categories.find((entry) => entry.id === rule?.categoryId);
    if (!category) {
      const prior = list.items.filter(({ data }) => data.name.toLowerCase() === name.toLowerCase())
        .map(({ data }) => itemCategory(group, data)).filter((entry) => entry && entry.system !== 'other');
      if (prior.length && prior.every((entry) => entry.id === prior[0].id)) category = prior[0];
    }
    if (!category && group === selected) category = matches[0];
    if (!category && matches[0]?.system) category = group.categories.find((entry) => entry.system === matches[0].system);
    if (!category) continue;
    result.assignments.push({
      id: await uuid5('08e5c5bdcd694454a1ffd611b6d9abc0', group.id), groupId: group.id, categoryId: category.id,
    });
    if (group === selected && category.system) {
      result.category = category.system;
      result.categoryMatchId = category.system;
    }
  }
  return result;
}
