// @vitest-environment node
import { EventEmitter } from 'node:events';

import { afterEach, it, expect, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('keeps the backend alive on cancel or a failed save and awaits a slow backup on window close', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 9001, exitCode: null, kill: vi.fn() });
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    getPath: () => 'temp',
    whenReady: () => Promise.resolve(),
    quit: vi.fn((): boolean => app.emit('before-quit', { preventDefault: vi.fn() })),
  });
  const loaded = vi.fn();
  const windows: WindowDouble[] = [];
  class WindowDouble extends EventEmitter {
    static getAllWindows() {
      return windows;
    }
    webContents = { setWindowOpenHandler: vi.fn() };
    loadFile = loaded;
    loadURL = loaded;
    constructor() {
      super();
      windows.push(this);
    }
  }
  const question = vi
    .fn()
    .mockResolvedValueOnce({ response: 2 })
    .mockResolvedValueOnce({ response: 0 })
    .mockResolvedValueOnce({ response: 1 })
    .mockResolvedValueOnce({ response: 0 });
  const errors = vi.fn();
  vi.doMock('./main_cleanup.js', () => ({ registerCleanup: vi.fn() }));
  vi.doMock('node:child_process', () => ({ spawn: () => child }));
  vi.doMock('electron', () => ({
    BrowserWindow: WindowDouble,
    app,
    ipcMain: { handle: vi.fn() },
    session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
    dialog: {
      showMessageBox: question,
      showErrorBox: errors,
      showSaveDialog: async () => ({ filePath: 'session.sqlite' }),
    },
  }));

  let finish!: (r: Response) => void;
  const backup = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const save = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockReturnValueOnce(backup);
  const shutdown = vi.fn(() => {
    child.emit('exit', 0);
    return new Response();
  });
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/health')) return Response.json({ pid: child.pid });
    if (url.endsWith('/stats'))
      return Response.json({ aircraftCount: 1, signalCount: 0, droneCount: 0 });
    if (url.endsWith('/save')) return save();
    if (url.endsWith('/shutdown')) return shutdown();
    throw new Error(url);
  });

  await import('./index.js');
  await vi.waitFor(() => expect(loaded).toHaveBeenCalledOnce());
  expect(app.listenerCount('before-quit')).toBe(1);
  const close = () => windows[0].emit('close', { preventDefault: vi.fn() });
  close();
  await vi.waitFor(() => expect(question).toHaveBeenCalledTimes(1));
  expect(save).not.toHaveBeenCalled();
  close();
  await vi.waitFor(() => expect(question).toHaveBeenCalledTimes(3));
  expect(question.mock.calls[2][1].title).toBe('Save Failed');
  expect(shutdown).not.toHaveBeenCalled();
  close();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  close();
  expect(shutdown).not.toHaveBeenCalled();
  expect(app.quit).toHaveBeenCalledTimes(3);
  finish(new Response());
  await vi.waitFor(() => expect(app.quit).toHaveBeenCalledTimes(4));
  expect(shutdown).toHaveBeenCalledOnce();
  expect(child.kill).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
});
