import axios from "axios";
import { headers } from "./headers";
import * as cheerio from "cheerio";
import { ProviderContext } from "./types";

const mockStorage = new Map<string, unknown>();

function cloneMockValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  const scoped = (globalThis as any).structuredClone;
  if (typeof scoped === "function") {
    try {
      return scoped(value) as T;
    } catch {
      // Fall through to a best-effort JSON clone for non-cloneable values.
    }
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

export const providerContext: ProviderContext = {
  axios,
  commonHeaders: headers,
  // WebView is only available inside the Vega Komix app. Local tooling gets a
  // clear, explicit failure instead of a fake successful empty challenge.
  openWebView: async (url: string) => {
    throw new Error(
      `WebView is not available in the local provider context (cannot open ${url})`,
    );
  },
  cheerio,
  kvStore: {
    get: async <T = unknown>(key: string): Promise<T | undefined> => {
      const val = mockStorage.get(key);
      return val !== undefined ? cloneMockValue(val as T) : undefined;
    },
    set: async (key: string, value: unknown): Promise<void> => {
      if (value === undefined) {
        mockStorage.delete(key);
        return;
      }
      mockStorage.set(key, cloneMockValue(value));
    },
    delete: async (key: string): Promise<boolean> => {
      return mockStorage.delete(key);
    },
    keys: async (): Promise<string[]> => {
      return Array.from(mockStorage.keys());
    },
    clear: async (): Promise<void> => {
      mockStorage.clear();
    },
  },
};
