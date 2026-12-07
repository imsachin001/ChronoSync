import { serializeChat, serializeNote, serializeTask } from './apiSerializers.js';

describe('legacy API ID compatibility', () => {
  test('serializes task and note IDs as _id for the existing frontend', () => {
    expect(serializeTask({ id: 'task-1', title: 'Task' })).toEqual({ title: 'Task', _id: 'task-1' });
    expect(serializeNote({ id: 'note-1', content: 'Note' })).toEqual({ content: 'Note', _id: 'note-1' });
  });

  test('serializes normalized chat message IDs without changing their order', () => {
    expect(serializeChat({
      id: 'chat-1',
      title: 'Chat',
      messages: [
        { id: 'message-1', position: 0, content: 'First' },
        { id: 'message-2', position: 1, content: 'Second' }
      ]
    })).toEqual({
      title: 'Chat',
      messages: [
        { position: 0, content: 'First', _id: 'message-1' },
        { position: 1, content: 'Second', _id: 'message-2' }
      ],
      _id: 'chat-1'
    });
  });
});
