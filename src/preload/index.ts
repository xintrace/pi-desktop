import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  BrowserAction,
  BrowserLayout,
  BrowserState,
  CommandEnvelope,
  DesktopSettings,
  GitRepoInfo,
  HostCommand,
  HostEnvelope,
  MarketCatalogResult,
  MobileAccessInfo,
  NotifyInput,
  NotifyTarget,
  OpenerOption,
  PiBridge,
  RefFileData,
  RunningChannel,
  ScheduledTaskUpdate,
  SubagentRun,
  SubagentRunDetail,
  UpdateState,
  WorktreeResult
} from '../shared/protocol'

const bridge: PiBridge = {
  runtime: 'desktop',
  workbench() { return ipcRenderer.invoke('pi:workbench') },
  updateWorkbench(action) { return ipcRenderer.invoke('pi:workbench-update', action) },
  usageReport(days) { return ipcRenderer.invoke('pi:usage-report', days) },
  send(workspace: string, command: HostCommand, channel?: string): void {
    const envelope: CommandEnvelope = { workspace, command, ...(channel ? { channel } : {}) }
    ipcRenderer.send('pi:send', envelope)
  },
  terminalStart(input: { workspace: string; cols: number; rows: number }): Promise<string> {
    return ipcRenderer.invoke('pi:terminal-start', input)
  },
  terminalWrite(id: string, data: string): void {
    ipcRenderer.send('pi:terminal-write', { id, data })
  },
  terminalResize(id: string, cols: number, rows: number): void {
    ipcRenderer.send('pi:terminal-resize', { id, cols, rows })
  },
  terminalStop(id: string): void {
    ipcRenderer.send('pi:terminal-stop', { id })
  },
  onTerminalData(listener: (input: { id: string; data: string }) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: { id: string; data: string }): void =>
      listener(payload)
    ipcRenderer.on('pi:terminal-data', handler)
    return () => ipcRenderer.removeListener('pi:terminal-data', handler)
  },
  onTerminalExit(listener: (input: { id: string; code: number }) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: { id: string; code: number }): void =>
      listener(payload)
    ipcRenderer.on('pi:terminal-exit', handler)
    return () => ipcRenderer.removeListener('pi:terminal-exit', handler)
  },
  onEvent(listener: (envelope: HostEnvelope) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: HostEnvelope): void => listener(payload)
    ipcRenderer.on('pi:event', handler)
    return () => ipcRenderer.removeListener('pi:event', handler)
  },
  pickWorkspace(): Promise<string | null> {
    return ipcRenderer.invoke('pi:pick-workspace')
  },
  closeWorkspace(workspace: string): Promise<void> {
    return ipcRenderer.invoke('pi:close-workspace', workspace)
  },
  closeChannel(channel: string): Promise<void> {
    return ipcRenderer.invoke('pi:close-channel', channel)
  },
  listChannels(): Promise<RunningChannel[]> {
    return ipcRenderer.invoke('pi:list-channels')
  },
  openPath(path: string): Promise<string | null> {
    return ipcRenderer.invoke('pi:open-path', path)
  },
  showInFolder(path: string): Promise<string | null> {
    return ipcRenderer.invoke('pi:show-in-folder', path)
  },
  pickDirectory(): Promise<string | null> {
    return ipcRenderer.invoke('pi:pick-directory')
  },
  listSystemFonts(): Promise<string[]> {
    return ipcRenderer.invoke('pi:list-fonts')
  },
  listOpeners(): Promise<OpenerOption[]> {
    return ipcRenderer.invoke('pi:list-openers')
  },
  pickRefFiles(): Promise<RefFileData[]> {
    return ipcRenderer.invoke('pi:pick-ref-files')
  },
  readRefFiles(paths: string[]): Promise<RefFileData[]> {
    return ipcRenderer.invoke('pi:read-ref-files', paths)
  },
  readClipboardImages(): Promise<RefFileData[]> {
    return ipcRenderer.invoke('pi:read-clipboard-images')
  },
  pathForFile(file: File): string {
    // preload 里拿到的是渲染进程的 File，webUtils 只在 preload 侧可用
    try {
      return webUtils.getPathForFile(file) || ''
    } catch {
      return ''
    }
  },
  gitInfo(path: string): Promise<GitRepoInfo> {
    return ipcRenderer.invoke('pi:git-info', path)
  },
  createWorktree(input: {
    repo: string
    branch: string
    existing: boolean
    target?: string
  }): Promise<WorktreeResult> {
    return ipcRenderer.invoke('pi:create-worktree', input)
  },
  gitCheckout(input: { repo: string; branch: string }): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke('pi:git-checkout', input)
  },
  gitReview(path: string) {
    return ipcRenderer.invoke('pi:git-review', path)
  },
  gitReviewFile(input) {
    return ipcRenderer.invoke('pi:git-review-file', input)
  },
  gitStage(input) {
    return ipcRenderer.invoke('pi:git-stage', input)
  },
  scratchWorkspace(): Promise<string> {
    return ipcRenderer.invoke('pi:scratch-workspace')
  },
  getSettings(): Promise<DesktopSettings> {
    return ipcRenderer.invoke('pi:get-settings')
  },
  updateSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings> {
    return ipcRenderer.invoke('pi:update-settings', patch)
  },
  openExternal(url: string): Promise<void> {
    return ipcRenderer.invoke('pi:open-external', url)
  },
  browserOpen(url?: string): Promise<void> {
    return ipcRenderer.invoke('pi:browser-open', url)
  },
  browserNavigate(url: string): Promise<void> {
    return ipcRenderer.invoke('pi:browser-navigate', url)
  },
  browserAction(action: BrowserAction): Promise<void> {
    return ipcRenderer.invoke('pi:browser-action', action)
  },
  browserLayout(layout: BrowserLayout): void {
    ipcRenderer.send('pi:browser-layout', layout)
  },
  browserGetState(): Promise<BrowserState> {
    return ipcRenderer.invoke('pi:browser-state')
  },
  onBrowserState(listener: (state: BrowserState) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, state: BrowserState): void => listener(state)
    ipcRenderer.on('pi:browser-state', handler)
    return () => ipcRenderer.removeListener('pi:browser-state', handler)
  },
  onBrowserOpenRequest(listener: () => void): () => void {
    const handler = (): void => listener()
    ipcRenderer.on('pi:browser-open-request', handler)
    return () => ipcRenderer.removeListener('pi:browser-open-request', handler)
  },
  appInfo(): Promise<{ version: string; electron: string; node: string; pi: string | null }> {
    return ipcRenderer.invoke('pi:app-info')
  },
  exportDiagnostics(): Promise<{ path: string | null; error?: string }> {
    return ipcRenderer.invoke('pi:export-diagnostics')
  },
  notify(input: NotifyInput): void {
    ipcRenderer.send('pi:notify', input)
  },
  onNotifyClick(listener: (target: NotifyTarget) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, target: NotifyTarget): void => listener(target)
    ipcRenderer.on('pi:notify-click', handler)
    return () => ipcRenderer.removeListener('pi:notify-click', handler)
  },
  setBadgeCount(count: number): void {
    ipcRenderer.send('pi:set-badge-count', count)
  },
  checkForUpdates(): Promise<UpdateState> {
    return ipcRenderer.invoke('pi:check-updates')
  },
  downloadUpdate(): Promise<void> {
    return ipcRenderer.invoke('pi:download-update')
  },
  installUpdate(): void {
    ipcRenderer.send('pi:install-update')
  },
  getUpdateState(): Promise<UpdateState> {
    return ipcRenderer.invoke('pi:update-state')
  },
  marketCatalog(force = false): Promise<MarketCatalogResult> {
    return ipcRenderer.invoke('pi:market-catalog', force)
  },
  onUpdateState(listener: (state: UpdateState) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState): void => listener(state)
    ipcRenderer.on('pi:update-state', handler)
    return () => ipcRenderer.removeListener('pi:update-state', handler)
  },
  listSubagentRuns(input: {
    workspace: string
    sessionFile: string | null
    sessionId: string | null
  }): Promise<SubagentRun[]> {
    return ipcRenderer.invoke('pi:list-subagent-runs', input)
  },
  readSubagentRun(input: {
    workspace: string
    sessionFile: string | null
    sessionId: string | null
    runId: string
    agent: string
  }): Promise<SubagentRunDetail | null> {
    return ipcRenderer.invoke('pi:read-subagent-run', input)
  },
  controlSubagentRun(input: {
    workspace: string
    sessionFile: string | null
    sessionId: string | null
    runId: string
    action: 'stop' | 'steer'
    message?: string
  }): Promise<{ ok: boolean; error?: string; state?: string }> {
    return ipcRenderer.invoke('pi:control-subagent-run', input)
  },
  getMobileAccessInfo(): Promise<MobileAccessInfo> {
    return ipcRenderer.invoke('pi:mobile-access-info')
  },
  configureMobileAccess(input: {
    enabled: boolean
    port?: number
    remoteEnabled?: boolean
  }): Promise<MobileAccessInfo> {
    return ipcRenderer.invoke('pi:mobile-access-configure', input)
  },
  rotateMobileAccessCode(): Promise<MobileAccessInfo> {
    return ipcRenderer.invoke('pi:mobile-access-rotate')
  },
  scheduledTasks() {
    return ipcRenderer.invoke('pi:scheduled-tasks')
  },
  createScheduledTask(input) {
    return ipcRenderer.invoke('pi:scheduled-task-create', input)
  },
  updateScheduledTask(input: ScheduledTaskUpdate) {
    return ipcRenderer.invoke('pi:scheduled-task-update', input)
  },
  deleteScheduledTask(id: string) {
    return ipcRenderer.invoke('pi:scheduled-task-delete', id)
  }
}

contextBridge.exposeInMainWorld('pi', bridge)
