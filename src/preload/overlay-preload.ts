/**
 * The overlay page can only receive what to show: no calls into the app.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';

contextBridge.exposeInMainWorld('deismOverlay', {
  onUpdate: (cb: (view: unknown) => void) => {
    ipcRenderer.on(IPC.overlayUpdate, (_e, view: unknown) => cb(view));
  },
});
