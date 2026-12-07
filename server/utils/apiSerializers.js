function withLegacyId(record) {
  if (!record) return record;
  const { id, ...fields } = record;
  return { ...fields, _id: id };
}

export function serializeTask(task) {
  return withLegacyId(task);
}

export function serializeNote(note) {
  return withLegacyId(note);
}

export function serializeChat(chat) {
  if (!chat) return chat;
  const serialized = withLegacyId(chat);
  serialized.messages = (chat.messages ?? []).map(message => withLegacyId(message));
  return serialized;
}
