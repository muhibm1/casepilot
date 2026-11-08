import { contextBridge, ipcRenderer } from "electron";

// The token never reaches the page: the main process holds it and makes the calls. The page can only ask
// for an allowed route through this bridge.
contextBridge.exposeInMainWorld("casepilot", {
  api: (method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> => ipcRenderer.invoke("api", method, path, body),
  chooseFolder: (): Promise<string | null> => ipcRenderer.invoke("choose-folder"),
  setDataDir: (dir: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("set-data-dir", dir),
});
