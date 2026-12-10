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

export interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class WebContents {
  send(channel: string, ...args: unknown[]): Promise<string>;
  loadURL(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): Promise<void>;
  stop(): Promise<void>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  setUserAgent(userAgent: string): Promise<void>;
  destroy(): Promise<void>;
  on(event: NewtWebViewEventName | string, listener: (...args: unknown[]) => void): this;
  once(event: NewtWebViewEventName | string, listener: (...args: unknown[]) => void): this;
  off(event: NewtWebViewEventName | string, listener: (...args: unknown[]) => void): this;
  emit(event: string, ...args: unknown[]): boolean;
}

export class View {
  readonly children: View[];
  setBounds(bounds: Rectangle): Promise<void>;
  getBounds(): Rectangle;
  setVisible(visible: boolean): Promise<void>;
  addChildView(view: View): Promise<boolean>;
  removeChildView(view: View): Promise<boolean>;
  on(event: string, listener: (...args: unknown[]) => void): this;
  once(event: string, listener: (...args: unknown[]) => void): this;
  off(event: string, listener: (...args: unknown[]) => void): this;
}

export class WebContentsView extends View {
  constructor(options?: Record<string, unknown>);
  readonly webContents: WebContents;
}

export class BrowserWindow {
  constructor(options?: BrowserWindowConstructorOptions);
  webContents: WebContents;
  readonly contentView: View;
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

/**
 * Event names dispatched by `<newt-webview>`.
 */
export type NewtWebViewEventName =
  | 'did-start-loading'
  | 'did-finish-load'
  | 'did-navigate'
  | 'page-title-updated';

/**
 * Native embedded browser rendered by a real Gecko
 * `<browser type="content" maychangeremoteness="true">` element.
 *
 * The element is upgraded automatically by the Newt.js chrome bridge, so it
 * can be used directly from any app page:
 *
 * ```html
 * <newt-webview src="https://example.com" style="flex: 1"></newt-webview>
 * ```
 *
 * The bridge keeps the native browser aligned with the element using
 * `ResizeObserver` and `MutationObserver`, and hides it when the element is
 * `hidden` or `display: none` (useful for tabbed interfaces).
 */
export interface NewtWebViewElement extends HTMLElement {
  useragent: string;
  /** Current document URL. Reading returns the last committed URL. */
  readonly url: string;
  /** Current document title, updated from Gecko. */
  readonly title: string;
  /** Whether the embedded browser can navigate backwards. */
  readonly canGoBack: boolean;
  /** Whether the embedded browser can navigate forwards. */
  readonly canGoForward: boolean;

  /** Initial/current source URL. Setting it navigates the webview. */
  src: string;

  /** Navigate the embedded browser to `url` (http, https, file, about...). */
  loadURL(url: string): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;

  addEventListener(
    type: NewtWebViewEventName,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions
  ): void;
  removeEventListener(
    type: NewtWebViewEventName,
    listener: (event: Event) => void,
    options?: boolean | EventListenerOptions
  ): void;
}

declare global {
  interface HTMLElementTagNameMap {
    'newt-webview': NewtWebViewElement;
  }
}

export interface IpcMainEvent {
  sender: null;
  reply(channel: string, value: unknown): void;
}

export const app: {
  userAgentFallback: string;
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
