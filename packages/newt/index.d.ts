export interface OpenDialogOptions {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
  properties?: Array<'openFile' | 'openDirectory' | 'multiSelections'>;
}

export interface SaveDialogOptions {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface OpenDialogReturnValue {
  canceled: boolean;
  filePaths: string[];
  filePath?: string;
}

export interface SaveDialogReturnValue {
  canceled: boolean;
  filePath: string;
  filePaths?: string[];
}

export interface BrowserWindowConstructorOptions {
  width?: number;
  height?: number;
  title?: string;
  frame?: boolean;
  icon?: string;
  preload?: string;
  webPreferences?: Record<string, unknown>;
}

export class WebContents {
  send(channel: string, ...args: unknown[]): Promise<string>;
}

export class BrowserWindow {
  constructor(options?: BrowserWindowConstructorOptions);
  webContents: WebContents;
  loadFile(relativePath: string): Promise<string>;
  loadURL(url: string): Promise<string>;
  setTitle(title: string): Promise<string>;
  minimize(): Promise<string>;
  maximize(): Promise<string>;
  close(): Promise<string>;
  on(event: string, listener: (...args: unknown[]) => void): this;
  once(event: string, listener: (...args: unknown[]) => void): this;
  off(event: string, listener: (...args: unknown[]) => void): this;
  emit(event: string, ...args: unknown[]): boolean;
}

export interface IpcMainEvent {
  sender: null;
  reply(channel: string, value: unknown): void;
}

export const app: {
  whenReady(): Promise<void>;
  quit(): void;
  getPath(name: 'home' | 'temp' | 'userData' | 'appPath'): string;
  getVersion(): string;
  getName(): string;
  on(event: 'ready-to-show' | 'closed' | 'window-all-closed' | string,
     listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): boolean;
};

export const ipcMain: {
  handle(channel: string, handler: (event: IpcMainEvent, ...args: any[]) => unknown): void;
  on(channel: string, handler: (event: IpcMainEvent, ...args: any[]) => unknown): void;
  removeHandler(channel: string): void;
};

export const ipcRenderer: {
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  on(channel: string, listener: (...args: unknown[]) => void): void;
  once(channel: string, listener: (...args: unknown[]) => void): void;
};

export const contextBridge: {
  exposeInMainWorld(apiKey: string, api: Record<string, unknown>): void;
};

export const shell: {
  openExternal(url: string): Promise<string>;
  openPath(targetPath: string): Promise<string>;
};

export const dialog: {
  showOpenDialog(options?: OpenDialogOptions): Promise<OpenDialogReturnValue>;
  showSaveDialog(options?: SaveDialogOptions): Promise<SaveDialogReturnValue>;
};

export const clipboard: {
  readText(): string;
  writeText(text: string): boolean;
};
