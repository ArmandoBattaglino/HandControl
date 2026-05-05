// HandControl — AppShell `dialog:pick-file` RPC tests (TASK #v2.75, AREA v2-8).
//
// Mirrors the AppShell-action-rpc / AppShell-background test pattern: we don't
// bootstrap the full AppShell. Instead we replicate the EXACT handler body
// from AppShell.ts as a small pure function and pin it down. The handler is
// short and deterministic; this gives us regression coverage without dragging
// in the heavy main-process dep graph.

import { describe, it, expect, vi } from 'vitest';

type DialogResult = { canceled: boolean; filePaths: string[] };
interface FakeDialog {
  showOpenDialog: (...args: unknown[]) => Promise<DialogResult>;
}

interface OpenDialogOptions {
  properties: ['openFile'];
  title?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

/** Mirror of the AppShell.ts handler, sans Electron globals. */
async function pickFileImpl(
  payload: unknown,
  dialog: FakeDialog,
): Promise<{ path: string | null }> {
  let title: string | undefined;
  let filters: Array<{ name: string; extensions: string[] }> | undefined;
  if (payload && typeof payload === 'object') {
    const o = payload as Record<string, unknown>;
    if (typeof o['title'] === 'string') title = o['title'];
    if (Array.isArray(o['filters'])) {
      const ok = (o['filters'] as unknown[]).every(
        (f) =>
          f !== null &&
          typeof f === 'object' &&
          typeof (f as { name?: unknown }).name === 'string' &&
          Array.isArray((f as { extensions?: unknown }).extensions) &&
          ((f as { extensions: unknown[] }).extensions as unknown[]).every(
            (x) => typeof x === 'string',
          ),
      );
      if (ok) filters = o['filters'] as Array<{ name: string; extensions: string[] }>;
    }
  }
  try {
    const dlgOpts: OpenDialogOptions = {
      properties: ['openFile'],
      ...(typeof title === 'string' ? { title } : {}),
      ...(filters ? { filters } : {}),
    };
    const res = await dialog.showOpenDialog(dlgOpts);
    if (res.canceled || res.filePaths.length === 0) {
      return { path: null };
    }
    return { path: res.filePaths[0] ?? null };
  } catch {
    return { path: null };
  }
}

describe('AppShell dialog:pick-file RPC (TASK #v2.75)', () => {
  it('returns first selected path on success and forces properties=[openFile]', async () => {
    const mock = vi.fn<unknown[], Promise<DialogResult>>(async () => ({
      canceled: false,
      filePaths: ['C:/Apps/foo.exe'],
    }));
    const dialog: FakeDialog = { showOpenDialog: mock };
    const res = await pickFileImpl(
      { title: 'Pick exe', filters: [{ name: 'Eseguibili', extensions: ['exe'] }] },
      dialog,
    );
    expect(res).toEqual({ path: 'C:/Apps/foo.exe' });
    expect(mock).toHaveBeenCalledTimes(1);
    const opts = mock.mock.calls[0]![0] as OpenDialogOptions;
    expect(opts.properties).toEqual(['openFile']);
    expect(opts.title).toBe('Pick exe');
    expect(opts.filters).toEqual([{ name: 'Eseguibili', extensions: ['exe'] }]);
  });

  it('returns {path:null} when the user cancels the dialog', async () => {
    const mock = vi.fn<unknown[], Promise<DialogResult>>(async () => ({
      canceled: true,
      filePaths: [],
    }));
    const dialog: FakeDialog = { showOpenDialog: mock };
    const res = await pickFileImpl(undefined, dialog);
    expect(res).toEqual({ path: null });
  });

  it('returns {path:null} when filePaths is empty even if not canceled', async () => {
    const mock = vi.fn<unknown[], Promise<DialogResult>>(async () => ({
      canceled: false,
      filePaths: [],
    }));
    const dialog: FakeDialog = { showOpenDialog: mock };
    const res = await pickFileImpl({}, dialog);
    expect(res).toEqual({ path: null });
  });

  it('drops malformed filter entries instead of forwarding them', async () => {
    const mock = vi.fn<unknown[], Promise<DialogResult>>(async () => ({
      canceled: false,
      filePaths: ['x'],
    }));
    const dialog: FakeDialog = { showOpenDialog: mock };
    await pickFileImpl(
      // Filters array shape is wrong (extensions is not an array of strings).
      { filters: [{ name: 'Bad', extensions: [42] }] },
      dialog,
    );
    const opts = mock.mock.calls[0]![0] as OpenDialogOptions;
    expect(opts.filters).toBeUndefined();
  });

  it('swallows showOpenDialog errors and returns {path:null}', async () => {
    const mock = vi.fn<unknown[], Promise<DialogResult>>(async () => {
      throw new Error('user closed app');
    });
    const dialog: FakeDialog = { showOpenDialog: mock };
    const res = await pickFileImpl({}, dialog);
    expect(res).toEqual({ path: null });
  });
});
