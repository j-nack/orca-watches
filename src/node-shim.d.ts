// The few Node APIs the worker uses, typed here so `tsc` needs no node_modules (the plugin has no install step).
declare module 'node:child_process' {
  export function execFile(file: string, args: readonly string[], options: { timeout?: number; maxBuffer?: number; env?: Record<string, string>; cwd?: string },
    callback: (error: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void): unknown
}
declare module 'node:fs' {
  export const promises: {
    readFile(path: string, encoding: 'utf8'): Promise<string>
    writeFile(path: string, data: string, options?: { mode?: number }): Promise<void>
    rm(path: string, options?: { force?: boolean }): Promise<void>
    appendFile(path: string, data: string, options?: { mode?: number }): Promise<void>
  }
  export function watch(path: string, options: { persistent?: boolean }, listener: () => void): { close(): void; on(event: 'error', fn: () => void): unknown }
  export function realpathSync(path: string): string
  export function readdirSync(path: string): string[]
  export function mkdirSync(path: string, options?: { recursive?: boolean }): unknown
}
declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}
declare module 'node:path' {
  export function join(...parts: string[]): string
  export function dirname(path: string): string
}
declare module 'node:url' {
  export function fileURLToPath(url: string): string
}
declare const process: { env: Record<string, string | undefined> }
