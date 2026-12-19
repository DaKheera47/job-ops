import { selectionNotice } from "@shared/extractors";
import type { JobSource } from "@shared/types";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getAuthScopedStorageKey } from "@/client/api/client";
import {
  DEFAULT_PIPELINE_SOURCES,
  orderedSources,
  PIPELINE_SOURCES_STORAGE_KEY,
} from "./constants";

export function getPipelineSourcesStorageKey(): string {
  return getAuthScopedStorageKey(PIPELINE_SOURCES_STORAGE_KEY);
}

function readPipelineSourcesStorage(storageKey: string): string | null {
  const scoped = localStorage.getItem(storageKey);
  if (scoped || storageKey === PIPELINE_SOURCES_STORAGE_KEY) return scoped;
  return localStorage.getItem(PIPELINE_SOURCES_STORAGE_KEY);
}

function migrateLegacyPipelineSourcesStorage(
  storageKey: string,
  raw: string,
): void {
  if (storageKey === PIPELINE_SOURCES_STORAGE_KEY) return;
  if (localStorage.getItem(storageKey)) return;
  localStorage.setItem(storageKey, raw);
}

const resolveAllowedSources = (enabledSources?: readonly JobSource[]) =>
  enabledSources && enabledSources.length > 0
    ? (enabledSources as JobSource[])
    : DEFAULT_PIPELINE_SOURCES;

const normalizeSources = (
  sources: JobSource[],
  allowedSources: JobSource[],
) => {
  const filtered = sources.filter((value) => allowedSources.includes(value));
  return filtered.length > 0
    ? filtered
    : allowedSources.filter((source) => !selectionNotice(source)).slice(0, 1);
};

const sourcesMatch = (left: JobSource[], right: JobSource[]) =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

export const usePipelineSources = (enabledSources?: readonly JobSource[]) => {
  const allowedSources = useMemo(
    () => resolveAllowedSources(enabledSources),
    [enabledSources],
  );
  const storageKey = useMemo(() => getPipelineSourcesStorageKey(), []);
  const [pipelineSources, setPipelineSources] = useState<JobSource[]>(() => {
    const defaults = allowedSources.filter(
      (source) => !selectionNotice(source),
    );
    try {
      const raw = readPipelineSourcesStorage(storageKey);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return defaults;
      const next = parsed.filter((value): value is JobSource =>
        orderedSources.includes(value),
      );
      migrateLegacyPipelineSourcesStorage(storageKey, raw);
      return normalizeSources(next, allowedSources);
    } catch {
      return defaults;
    }
  });

  useEffect(() => {
    setPipelineSources((current) => {
      const normalized = normalizeSources(current, allowedSources);
      return sourcesMatch(current, normalized) ? current : normalized;
    });
  }, [allowedSources]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(pipelineSources));
    } catch {
      // Ignore localStorage errors
    }
  }, [pipelineSources, storageKey]);

  const toggleSource = useCallback(
    (source: JobSource, checked: boolean) => {
      if (!allowedSources.includes(source)) return;
      setPipelineSources((current) => {
        const next = checked
          ? Array.from(new Set([...current, source]))
          : current.filter((value) => value !== source);

        return next.length === 0 ? current : next;
      });
    },
    [allowedSources],
  );

  return { pipelineSources, setPipelineSources, toggleSource };
};
