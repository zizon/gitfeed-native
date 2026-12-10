/**
 * Where the data layer says something went wrong.
 *
 * The store and the git path are shared by the CLI, by the Host half and by the
 * suites, so they do not take a logger. One function is installed where the
 * Host plugs in — a wrapper over its own `logger`, so a repaired shard or a
 * failed rebase abort reaches the harness log — and the console is what a CLI
 * run and a suite get until something installs.
 */

/** Where one warning line goes. */
export type WarnSink = (message: string) => void

let sink: WarnSink = console.warn.bind(console)

/**
 * Point the data layer's warnings at a logger.
 * @param next - the sink; the plugin installs `ctx.logger.warn` here.
 */
export function useWarnSink(next: WarnSink): void {
  sink = next
}

/**
 * Say one thing about the data on disk.
 * @param message - the sentence to log.
 */
export function warn(message: string): void {
  sink(message)
}
