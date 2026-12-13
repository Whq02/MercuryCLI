export declare function packs(): Array<string>

export declare function version(): string

export declare namespace desktop {
  export function accessibilityTree(pid: number, maxDepth: number, maxCount: number, scope?: string | undefined | null, requestWebAccessibility?: boolean | undefined | null, observation?: boolean | undefined | null): desktop.TreeAnswer
  export function activateApplication(pid: number, identity: string): void
  export interface ApplicationAnswer {
    identity?: string
    name?: string
    pid?: number
    title?: string
    bounds?: desktop.BoundsRecord
    windowId?: string
    tty?: string
    bundlePath?: string
    reason?: string
  }
  export interface BoundsRecord {
    x: number
    y: number
    width: number
    height: number
  }
  export function cancel(): void
  export function capture(display: number): Promise<CaptureAnswer>
  export interface CaptureAnswer {
    png: Buffer
    width: number
    height: number
    scale: number
    display: number
    displayId: string
    originX: number
    originY: number
    capturedAt: number
  }
  export function captureRegion(display: number, bounds: desktop.BoundsRecord): Promise<CaptureAnswer>
  export function click(x: number, y: number, button: string, count: number): void
  export function clickablePoint(pid: number, element: desktop.TreeElement): desktop.ClickablePointAnswer
  export interface ClickablePointAnswer {
    x?: number
    y?: number
    road?: string
    reason?: string
  }
  export function cursor(): desktop.CursorAnswer
  export interface CursorAnswer {
    x?: number
    y?: number
    display?: number
    reason?: string
  }
  export interface DisplayRecord {
    index: number
    id: string
    originX: number
    originY: number
    width: number
    height: number
    scale: number
    primary: boolean
    work?: BoundsRecord
  }
  export function displays(): desktop.DisplaysAnswer
  export interface DisplaysAnswer {
    displays: Array<desktop.DisplayRecord>
    reason?: string
  }
  export function drag(fromX: number, fromY: number, toX: number, toY: number, button: string): Promise<void>
  export interface ElementText {
    text: string
    role: string
    title?: string
    truncated: boolean
  }
  export function findApplication(name: string): desktop.ApplicationAnswer
  export function focusedText(pid: number): desktop.FocusedText | null
  export interface FocusedText {
    text: string
    role: string
    title?: string
    visibleRange?: desktop.TextRange
  }
  export function frontmostApplication(): desktop.ApplicationAnswer
  export function held(): desktop.HeldAnswer
  export interface HeldAnswer {
    buttons: Array<string>
    keys: Array<string>
  }
  export function keyboardIdleMs(): number | null
  export function keyDown(key: string): void
  export function keyTap(key: string, modifiers: Array<string>): void
  export function keyUp(key: string): void
  export function mouseDown(button: string): void
  export function mouseMove(x: number, y: number): void
  export function mouseUp(button: string): void
  export function ocrLanguages(): Array<string>
  export function ownTerminalApplication(identity?: string | undefined | null, tty?: string | undefined | null, front?: number | undefined | null): desktop.ApplicationAnswer
  export function packVersion(): string
  export function permissions(): desktop.PermissionsAnswer
  export interface PermissionsAnswer {
    session: string
    screenCapture: string
    input: string
    reason?: string
  }
  export function readClipboard(): string
  export function readElement(pid: number, element: desktop.TreeElement): desktop.ElementText | null
  export function recogniseText(bytes: Buffer, page?: number | undefined | null): Promise<string>
  export function releaseAll(): desktop.HeldAnswer
  export function requestPermissions(): desktop.PermissionsAnswer
  export function runCompanion(): void
  export function scroll(x: number, y: number, deltaX: number, deltaY: number): void
  export interface ScrollAnswer {
    scrolled: boolean
    road?: string
    frame?: desktop.BoundsRecord
    reason?: string
  }
  export function scrollToVisible(pid: number, element: desktop.TreeElement, wheel?: boolean | undefined | null): desktop.ScrollAnswer
  export function setValue(pid: number, element: desktop.TreeElement, text: string): desktop.ValueAnswer
  export interface TextRange {
    location: number
    length: number
  }
  export interface TreeAnswer {
    elements: Array<desktop.TreeElement>
    focused?: desktop.TreeElement
    truncated: boolean
    reason?: string
    scope?: string
    webContent?: string
    webAccessibility?: boolean
    webSurface?: boolean
    windowId?: string
  }
  export interface TreeElement {
    depth: number
    role: string
    title?: string
    value?: string
    frame?: desktop.BoundsRecord
    focused?: boolean
    nth?: number
    offscreen?: boolean
  }
  export function typeText(text: string, gapMs?: number | undefined | null): Promise<void>
  export interface ValueAnswer {
    set: boolean
    value?: string
    reason?: string
  }
}

export declare namespace embed {
  export function cpuFloor(): embed.CpuFloorAnswer
  export interface CpuFloorAnswer {
    arch: string
    floor: string
    met: boolean
    missing: Array<string>
  }
  export function embed(handle: number, text: string, isQuery?: boolean | undefined | null): Array<number>
  export function embedBatch(handle: number, texts: Array<string>, isQuery?: boolean | undefined | null): Array<Array<number>>
  export function embedBatchAsync(handle: number, texts: Array<string>, isQuery?: boolean | undefined | null): Promise<number[][]>
  export interface EmbedModelInfo {
    name: string
    architecture: string
    dimension: number
    layers: number
    pooling: string
  }
  export function engineVersion(): string
  export function loadModel(path: string): number
  export function modelInfo(handle: number): embed.EmbedModelInfo
  export function packVersion(): string
  export function systemInfo(): string
  export function unloadModel(handle: number): void
}

export declare namespace tty {
  export function adoptOrphans(): string | null
  export interface JobAnswer {
    job?: number
    reason?: string
  }
  export function jobAssign(job: number, pid: number): string | null
  export function jobAwaitAlone(job: number): string | null
  export function jobCreate(name: string | undefined | null, killOnClose: boolean): tty.JobAnswer
  export function jobEndWith(waiter: number): tty.JobEndWithAnswer
  export interface JobEndWithAnswer {
    bound: boolean
    gone: boolean
    reason?: string
  }
  export function jobGiveBack(): void
  export interface JobNamesAnswer {
    names: Array<string>
    reason?: string
  }
  export function jobOpen(name: string): tty.JobAnswer
  export function jobProcesses(job: number): tty.JobProcessesAnswer
  export interface JobProcessesAnswer {
    processes?: number
    reason?: string
  }
  export function jobQueryOnly(job: number): string | null
  export function jobsHolding(pid: number, prefix: string, createdMs?: number | undefined | null): tty.JobNamesAnswer
  export interface OwnerFileAnswer {
    guard?: object
    code?: string
    reason?: string
  }
  export function ownerFileClose(guard: object): void
  export function ownerFileCreate(path: string): tty.OwnerFileAnswer
  export function ownerFileCreateAsync(path: string): Promise<tty.OwnerFileAnswer>
  export function ownProcessGroup(): tty.ProcessGroupAnswer
  export function peerProcess(fd: number): tty.PeerProcessAnswer
  export interface PeerProcessAnswer {
    pid?: number
    uid?: number
    startedAtMs?: number
    reason?: string
  }
  export function pipeClose(server: number): string | null
  export function pipeConnect(name: string, waitMs: number, onPeer: (peer: tty.PipePeer) => void): string | null
  export interface PipePeer {
    fd?: number
    pid?: number
    createdMs?: number
    reason?: string
  }
  export function pipeServe(name: string, onPeer: (peer: tty.PipePeer) => void): tty.PipeServerAnswer
  export interface PipeServerAnswer {
    server?: number
    reason?: string
  }
  export function processArguments(pid: number): tty.ProcessArgumentsAnswer
  export interface ProcessArgumentsAnswer {
    arguments?: Array<string>
    reason?: string
  }
  export function processEnvironment(pid: number): tty.ProcessEnvironmentAnswer
  export interface ProcessEnvironmentAnswer {
    variables?: Array<string>
    reason?: string
  }
  export interface ProcessGroupAnswer {
    pgid?: number
    reason?: string
  }
  export function processStart(pid: number, legacy: boolean): tty.ProcessStartAnswer
  export interface ProcessStartAnswer {
    start?: string
    gone: boolean
    reason?: string
  }
  export function reapChild(pid: number): boolean
  export function reclaimTerminal(fd: number): tty.TerminalReclaimAnswer
  export function tcpListener(port: number): tty.TcpListenerAnswer
  export interface TcpListenerAnswer {
    pid?: number
    reason?: string
  }
  export function tcpPeer(doorPort: number, peerPort: number): tty.TcpPeerAnswer
  export interface TcpPeerAnswer {
    pid?: number
    createdMs?: number
    reason?: string
  }
  export interface TerminalReclaimAnswer {
    reclaimed: boolean
    before?: number
    after?: number
    reason?: string
  }
  export function ttyForegroundGroup(fd: number): tty.ProcessGroupAnswer
}

export declare namespace voice {
  export function cancelCapture(handle: number): void
  export function captureErrors(handle: number): voice.CaptureErrors
  export interface CaptureErrors {
    transient: number
    lastTransient?: string
    fatal?: string
  }
  export function defaultInputDevice(): string | null
  export function lastCaptureErrors(handle: number): voice.CaptureErrors | null
  export function listInputDevices(): Array<string>
  export function packVersion(): string
  export function startCapture(onPcm?: (pcm: Buffer) => void): Promise<number>
  export function stopCapture(handle: number): Promise<Buffer>
}

export declare namespace whisper {
  export function cancelStream(handle: number): void
  export function cpuFloor(): whisper.CpuFloorAnswer
  export interface CpuFloorAnswer {
    arch: string
    floor: string
    met: boolean
    missing: Array<string>
  }
  export function engineVersion(): string
  export function feedStream(handle: number, pcm: Buffer): void
  export function finishStream(handle: number): Promise<TranscriptAnswer>
  export function loadModel(path: string, useGpu?: boolean | undefined | null): Promise<number>
  export function modelInfo(handle: number): whisper.ModelInfo
  export interface ModelInfo {
    backend: 'metal' | 'vulkan' | 'cpu'
    engine: 'whisper' | 'parakeet'
    multilingual: boolean
    kind: string
  }
  export function openStream(handle: number, options: whisper.StreamOptions): Promise<number>
  export function packVersion(): string
  export interface StreamOptions {
    language?: string
    prompt?: string
  }
  export function systemInfo(): string
  export function transcribe(handle: number, pcm: Buffer, options?: whisper.TranscribeOptions | undefined | null): Promise<TranscriptAnswer>
  export interface TranscribeOptions {
    language?: string
    threads?: number
    prompt?: string
  }
  export interface TranscriptAnswer {
    phrases?: number
    samples?: number
    tailReady?: boolean
    text: string
    ms: number
    language: string
    segments: number
    timedSegments: Array<whisper.TranscriptSegment>
  }
  export interface TranscriptSegment {
    text: string
    startMs: number
    endMs: number
  }
  export function unloadModel(handle: number): void
}
