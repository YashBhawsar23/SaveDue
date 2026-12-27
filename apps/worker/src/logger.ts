import type { LogLevel } from "@saved-resources/shared";

const LOG_PRIORITY: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: 100,
};

export interface WorkerLogger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export function createWorkerLogger(
  minLevel: LogLevel,
  writeLine: (line: string) => void = (line) => console.log(line),
  alwaysEmitEvents?: ReadonlySet<string>,
): WorkerLogger {
  const threshold = LOG_PRIORITY[minLevel];

  const emit = (
    level: Exclude<LogLevel, "silent">,
    event: string,
    fields?: Record<string, unknown>,
  ) => {
    const forceControl = alwaysEmitEvents?.has(event) ?? false;
    if (!forceControl && LOG_PRIORITY[level] < threshold) {
      return;
    }

    const record = {
      timestamp: new Date().toISOString(),
      service: "worker",
      level,
      event,
      ...fields,
    };
    writeLine(JSON.stringify(record));
  };

  return {
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
  };
}
