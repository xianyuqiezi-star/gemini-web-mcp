// Shared single-flight mutex + bounded async task queue
import crypto from "node:crypto";

const MAX_STORED_TASKS = 50;
const MAX_PENDING_TASKS = 10;

const tasks = new Map();
let lockChain = Promise.resolve();
let busyTaskId = null;
let pendingCount = 0;

export function isBusy() {
  return busyTaskId !== null;
}

export function getBusyTaskId() {
  return busyTaskId;
}

export function getTask(id) {
  return tasks.get(id) || null;
}

export function listTasks(limit = 10) {
  return [...tasks.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
    .map(({ id, status, promptPreview, createdAt, updatedAt, error }) => ({
      id,
      status,
      promptPreview,
      createdAt: new Date(createdAt).toISOString(),
      updatedAt: new Date(updatedAt).toISOString(),
      error: error || undefined
    }));
}

export function withBrowserLock(fn) {
  const next = lockChain.then(() => fn());
  lockChain = next.catch(() => {});
  return next;
}

function evictCompletedTasks() {
  if (tasks.size <= MAX_STORED_TASKS) return;
  for (const [key, t] of tasks) {
    if (tasks.size <= MAX_STORED_TASKS) break;
    if (t.status === "done" || t.status === "error" || t.status === "timeout") {
      tasks.delete(key);
    }
  }
}

export function enqueueTask(prompt, runner) {
  if (pendingCount >= MAX_PENDING_TASKS) {
    throw new Error(`Task queue is full (max ${MAX_PENDING_TASKS} pending tasks). Wait for running tasks to finish.`);
  }
  const id = `gem_${crypto.randomBytes(4).toString("hex")}`;
  const task = {
    id,
    status: "queued",
    promptPreview: String(prompt || "").slice(0, 80),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    result: null,
    error: null
  };
  tasks.set(id, task);
  pendingCount++;
  evictCompletedTasks();

  const done = withBrowserLock(async () => {
    busyTaskId = id;
    task.status = "running";
    task.updatedAt = Date.now();
    try {
      const res = await runner((patch) => {
        Object.assign(task, patch, { updatedAt: Date.now() });
      });
      task.status = "done";
      task.result = res;
      task.updatedAt = Date.now();
      return res;
    } catch (err) {
      task.status = err?.code === "ETIMEDOUT" ? "timeout" : "error";
      task.error = err?.message || String(err);
      task.updatedAt = Date.now();
      throw err;
    } finally {
      busyTaskId = null;
      pendingCount = Math.max(0, pendingCount - 1);
      evictCompletedTasks();
    }
  });

  return { task, done };
}

export function _resetForTest() {
  tasks.clear();
  lockChain = Promise.resolve();
  busyTaskId = null;
  pendingCount = 0;
}
