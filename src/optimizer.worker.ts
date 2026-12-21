// 优化器 Web Worker: 把可能较慢的多起点/深度优化移出主线程
import { optimizePlans, type OptimizeInput, type OptimizeResult } from "./optimizer";

export interface CalcRequest {
  id: number;
  input: OptimizeInput;
  deepSearch: boolean;
}

export interface CalcResponse {
  id: number;
  results: OptimizeResult[];
  error?: string;
}

interface WorkerScope {
  onmessage: ((ev: MessageEvent<CalcRequest>) => void) | null;
  postMessage: (msg: CalcResponse) => void;
}

const ctx = self as unknown as WorkerScope;

ctx.onmessage = (ev) => {
  const { id, input, deepSearch } = ev.data;
  try {
    ctx.postMessage({ id, results: optimizePlans(input, deepSearch) });
  } catch (e) {
    ctx.postMessage({ id, results: [], error: e instanceof Error ? e.message : String(e) });
  }
};
