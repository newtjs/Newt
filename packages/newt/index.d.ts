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


export interface ContextMenuParams {
  x: number;
  y: number;

  screenX: number;
  screenY: number;
  menuSourceType: 'none' | 'mouse' | 'keyboard' | 'touch' | 'pen';
  linkURL: string;
  linkText: string;

  linkProtocol: string;
  pageURL: string;
  frameURL: string;
  srcURL: string;

  mediaType: 'none' | 'image' | 'audio' | 'video' | 'canvas';
  hasImageContents: boolean;

  mediaFlags: {
    inError: boolean;
    isPaused: boolean;
    isMuted: boolean;
    isLooping: boolean;
  };
  titleText: string;
  altText: string;
  suggestedFilename: string;
  referrerPolicy: string;
  selectionText: string;
  isEditable: boolean;
  spellcheckEnabled: boolean;
  formControlType: string;

  editFlags: {
    canUndo: boolean;
    canRedo: boolean;
    canCut: boolean;
    canCopy: boolean;
    canPaste: boolean;
    canDelete: boolean;
    canSelectAll: boolean;
  };
  frameCharset: string;
  frameId: number;
  isTopLevelFrame: boolean;
  target: {
    kind: 'view';
    viewId: number;
  } | null;
}

export interface ContextMenuEvent {
  sender: WebContents;

  preventDefault(): void;
}

export interface Size {
  width: number;
  height: number;
}

export interface FindInPageOptions {
  caseSensitive?: boolean;

  forward?: boolean;
}

export interface FindInPageResult {

  found: boolean;
}

export interface NavigationEntry {
  url: string;
  title: string;
}

export interface NavigationHistory {
  getAllEntries(): NavigationEntry[];
  getActiveIndex(): number;
}





export interface Cookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  session: boolean;
  expirationDate?: number;
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

export interface CookieGetDetails {
  url?: string;
  domain?: string;
  name?: string;
  path?: string;
  secure?: boolean;
  session?: boolean;
}

export interface CookieSetDetails {
  url: string;
  name: string;
  value?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;

  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

export interface CookieRemoveDetails {
  url?: string;
  domain?: string;
  name: string;
  path?: string;
}

export interface SessionCookies {
  get(details?: CookieGetDetails): Promise<Cookie[]>;
  set(details: CookieSetDetails): Promise<boolean>;
  remove(details: CookieRemoveDetails): Promise<boolean>;
}


export type PermissionDecision = 'granted' | 'denied' | 'prompt';







export type PermissionType = 'geo' | 'geolocation' | 'desktop-notification' | 'notifications';

export interface SessionPermissions {
  get(origin: string, permission: PermissionType): Promise<PermissionDecision>;

  set(origin: string, permission: PermissionType, decision: PermissionDecision): Promise<boolean>;

  remove(origin: string, permission: PermissionType): Promise<boolean>;
}


export interface PermissionRequestInfo {

  readonly origin: string;

  readonly permission: string;

  readonly type: string;

  readonly userContextId: number;

  readonly partition: string;
}





export type PermissionRequestHandler = (
  info: PermissionRequestInfo
) => boolean | string | void | Promise<boolean | string | void>;

export interface Session {

  readonly partition: string;

  readonly userContextId: number;
  readonly cookies: SessionCookies;
  readonly permissions: SessionPermissions;





  setPermissionRequestHandler(
    handler: PermissionRequestHandler | null,
    options?: { timeoutMs?: number }
  ): void;
}

export const session: {
  readonly defaultSession: Session;
  fromPartition(partition: string): Session;
};

export type DownloadState = 'in_progress' | 'completed' | 'failed' | 'cancelled';





export class DownloadItem {
  readonly url: string;
  readonly path: string;
  readonly filename: string;
  readonly receivedBytes: number;

  readonly totalBytes: number | null;

  readonly percent: number | null;
  readonly state: DownloadState;
  readonly error: string | null;
  cancel(): Promise<boolean>;
  on(event: 'started' | 'progress' | 'done' | 'failed' | 'cancelled' | 'removed',
     listener: (item: DownloadItem) => void): this;
  once(event: 'started' | 'progress' | 'done' | 'failed' | 'cancelled' | 'removed',
     listener: (item: DownloadItem) => void): this;
  off(event: 'started' | 'progress' | 'done' | 'failed' | 'cancelled' | 'removed',
     listener: (item: DownloadItem) => void): this;
  emit(event: string, ...args: unknown[]): boolean;
}

export interface Downloads {
  on(event: 'started' | 'progress' | 'done' | 'failed' | 'cancelled',
     listener: (item: DownloadItem) => void): this;
  once(event: 'started' | 'progress' | 'done' | 'failed' | 'cancelled',
     listener: (item: DownloadItem) => void): this;
  off(event: 'started' | 'progress' | 'done' | 'failed' | 'cancelled',
     listener: (item: DownloadItem) => void): this;
  removeListener(event: 'started' | 'progress' | 'done' | 'failed' | 'cancelled',
     listener: (item: DownloadItem) => void): void;
  emit(event: string, ...args: unknown[]): boolean;
}





export const downloads: Downloads;

export class WebContents {
  private constructor();
  loadURL(url: string): Promise<boolean>;
  loadFile(filePath: string): Promise<boolean>;
  goBack(): Promise<boolean>;
  goForward(): Promise<boolean>;
  goToOffset(offset: number): Promise<boolean>;
  canGoToOffset(offset: number): boolean;
  goToIndex(index: number): Promise<boolean>;
  reload(): Promise<boolean>;
  reloadIgnoringCache(): Promise<boolean>;
  stop(): Promise<boolean>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  readonly navigationHistory: NavigationHistory;

  readonly session: Session;
  setUserAgent(userAgent: string): Promise<boolean>;






  executeJavaScript<T = unknown>(code: string): Promise<T>;

  insertCSS(css: string): Promise<string>;

  removeCSS(key: string): Promise<boolean>;

  focus(): Promise<boolean>;
  getZoomFactor(): number;

  setZoomFactor(factor: number): Promise<boolean>;
  findInPage(text: string, options?: FindInPageOptions): Promise<FindInPageResult>;
  stopFindInPage(): Promise<boolean>;
  on(event: 'context-menu', listener: (event: ContextMenuEvent, params: ContextMenuParams) => void): this;
  on(event: 'did-fail-load', listener: (event: object, params: FailedLoadParams) => void): this;
  on(event: 'did-navigate-in-page', listener: (event: object, url: string, isMainFrame: boolean) => void): this;
  on(event: 'did-navigate', listener: (event: object, url: string) => void): this;
  on(event: 'page-favicon-updated', listener: (event: object, favicons: string[]) => void): this;
  on(event: WebContentsEventName | string, listener: (...args: unknown[]) => void): this;
  once(event: WebContentsEventName | string, listener: (...args: unknown[]) => void): this;
  off(event: WebContentsEventName | string, listener: (...args: unknown[]) => void): this;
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

export interface WebContentsViewOptions {
  session?: Session;
}

export class WebContentsView extends View {
  constructor(options?: WebContentsViewOptions);
  readonly webContents: WebContents;

  destroy(): Promise<boolean>;
}

export class BrowserWindow {
  constructor(options?: BrowserWindowConstructorOptions);
  readonly contentView: View;

  getSize(): Size;
  on(event: 'resize', listener: (size: Size) => void): this;
  on(event: 'focus' | 'closed', listener: () => void): this;

  sendToRenderer(channel: string, ...args: unknown[]): Promise<string>;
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


export type WebContentsEventName =
  | 'did-start-loading'
  | 'did-finish-load'
  | 'did-stop-loading'
  | 'did-fail-load'
  | 'did-navigate'
  | 'did-navigate-in-page'
  | 'page-title-updated'
  | 'page-favicon-updated'
  | 'context-menu';


export interface FailedLoadParams {

  errorCode: number | null;

  errorDescription: string | null;

  validatedURL: string | null;
  isMainFrame: true;
}





export interface MenuItemConstructorOptions {
  id?: string;
  label?: string;
  type?: 'normal' | 'separator' | 'checkbox' | 'radio' | 'submenu';
  enabled?: boolean;
  visible?: boolean;
  checked?: boolean;
  click?: (menuItem: MenuItem, browserWindow: BrowserWindow | null) => void;
  submenu?: Menu | MenuItemConstructorOptions[];
}

export class MenuItem {
  constructor(options?: MenuItemConstructorOptions);
  id: string | null;
  label: string;
  type: 'normal' | 'separator' | 'checkbox' | 'radio' | 'submenu';
  enabled: boolean;
  visible: boolean;
  checked: boolean;
  click: ((menuItem: MenuItem, browserWindow: BrowserWindow | null) => void) | null;
  submenu: Menu | null;
}


export interface PopupOptions {
  window?: BrowserWindow;
  x?: number;
  y?: number;
  screenX?: number;
  screenY?: number;
}

export class Menu {
  constructor();
  static buildFromTemplate(template: Array<MenuItemConstructorOptions | MenuItem>): Menu;
  items: MenuItem[];
  append(item: MenuItem): this;
  insert(position: number, item: MenuItem): this;
  remove(item: MenuItem): this;
  getMenuItemById(id: string): MenuItem | null;
  popup(options?: PopupOptions): void;
  closePopup(): void;
  on(event: 'menu-will-show' | 'menu-will-close', listener: () => void): this;
  once(event: 'menu-will-show' | 'menu-will-close', listener: () => void): this;
  off(event: 'menu-will-show' | 'menu-will-close', listener: () => void): this;
  emit(event: string, ...args: unknown[]): boolean;
}





export interface IpcMainInvokeEvent {
  sender: BrowserWindow;
  channel: string;
}

export type AppEventName =
  | 'before-quit'
  | 'ready-to-show'
  | 'closed'
  | 'window-all-closed';

export interface App {
  userAgentFallback: string;
  whenReady(): Promise<void>;
  quit(): void;
  getPath(name: 'home' | 'temp' | 'userData' | 'appPath'): string;
  getVersion(): string;
  getName(): string;
  on(event: AppEventName | string,
     listener: (...args: unknown[]) => void): this;
  once(event: AppEventName | string, listener: (...args: unknown[]) => void): this;
  off(event: AppEventName | string, listener: (...args: unknown[]) => void): this;
  emit(event: string, ...args: unknown[]): boolean;
}

export const app: App;

export const ipcMain: {
  handle(channel: string, handler: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void;
  removeHandler(channel: string): void;
};





export interface IpcRendererEvent {
  sender: 'main';
  channel: string;
}

export const ipcRenderer: {
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  on(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): void;
  once(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): void;
  removeListener(channel: string, listener: (...args: any[]) => void): void;
  off(channel: string, listener: (...args: any[]) => void): void;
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
