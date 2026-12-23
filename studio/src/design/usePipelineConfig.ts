import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveModalitySourcing } from '../shared/projectPresets.ts';
import type {
  AssetModality,
  PipelineApiPayload,
  PipelineConfig,
  ProvenancePayload,
  TierOptionConfig,
} from '../shared/types.ts';

export interface PipelineConfigApi {
  config: PipelineConfig | null;
  existsOnDisk: boolean;
  availableLoras: string[];
  availablePalettes: string[];
  provenance: ProvenancePayload;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  setConfig: (updater: (prev: PipelineConfig) => PipelineConfig) => void;
  saveConfig: (override?: PipelineConfig) => Promise<boolean>;
  refresh: () => Promise<void>;
  refreshProvenance: () => Promise<void>;
  getTargetTiers: (modality: AssetModality) => Array<{ value: string; label: string }>;
}

const EMPTY_PROVENANCE: ProvenancePayload = {
  assets: {},
  creditsMarkdown: '',
};

export function usePipelineConfig(): PipelineConfigApi {
  const [config, setConfigState] = useState<PipelineConfig | null>(null);
  const [existsOnDisk, setExistsOnDisk] = useState(false);
  const [availableLoras, setAvailableLoras] = useState<string[]>([]);
  const [availablePalettes, setAvailablePalettes] = useState<string[]>([]);
  const [provenance, setProvenance] = useState<ProvenancePayload>(EMPTY_PROVENANCE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const configRef = useRef<PipelineConfig | null>(null);
  configRef.current = config;
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const refreshProvenance = useCallback(async (signal?: AbortSignal) => {
    try {
      const resp = await fetch('/api/pipeline/provenance', signal ? { signal } : undefined);
      if (resp.ok && !signal?.aborted) {
        setProvenance((await resp.json()) as ProvenancePayload);
      }
    } catch {
      // ignore
    }
  }, []);

  const refresh = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const resp = await fetch('/api/pipeline', { signal: controller.signal });
      if (seq !== seqRef.current || controller.signal.aborted) return;
      if (resp.ok) {
        const data = (await resp.json()) as PipelineApiPayload;
        if (seq !== seqRef.current || controller.signal.aborted) return;
        setConfigState(data.config);
        setExistsOnDisk(data.existsOnDisk);
        setAvailableLoras(data.availableLoras || []);
        setAvailablePalettes(data.availablePalettes || []);
        setDirty(false);
      }
      await refreshProvenance(controller.signal);
    } catch {
      // ignore abort/network error
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [refreshProvenance]);

  useEffect(() => {
    void refresh();
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [refresh]);

  const setConfig = useCallback((updater: (prev: PipelineConfig) => PipelineConfig) => {
    if (!configRef.current) return;
    setConfigState((prev) => {
      if (!prev) return prev;
      return updater(structuredClone(prev));
    });
    setDirty(true);
  }, []);

  const saveConfig = useCallback(
    async (override?: PipelineConfig): Promise<boolean> => {
      const target = override || config;
      if (!target) return false;
      setSaving(true);
      try {
        const resp = await fetch('/api/pipeline', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(target),
        });
        if (!resp.ok) return false;
        const data = (await resp.json()) as PipelineApiPayload;
        setConfigState(data.config);
        setExistsOnDisk(data.existsOnDisk);
        setAvailableLoras(data.availableLoras || []);
        setAvailablePalettes(data.availablePalettes || []);
        setDirty(false);
        return true;
      } catch {
        return false;
      } finally {
        setSaving(false);
      }
    },
    [config]
  );

  const getTargetTiers = useCallback(
    (modality: AssetModality): Array<{ value: string; label: string }> => {
      const base = [{ value: '', label: 'Auto / Agent decides' }];
      if (!config) return base;
      const list: TierOptionConfig[] = config.target_tiers?.[modality] || [];
      const src = config.sourcing;
      const modPolicy = resolveModalitySourcing(src, modality);
      const filtered = list.filter((t) => {
        if (!t.enabled) return false;
        if (t.kind === 'source_local' && !src.allow_local_library) return false;
        if (t.kind === 'source_open' && !modPolicy.allow_open_source) return false;
        if (t.kind === 'source_paid' && !modPolicy.allow_paid_packs) return false;
        if (t.kind === 'ai_gen' && !modPolicy.allow_ai_generation) return false;
        return true;
      });
      return [...base, ...filtered.map((t) => ({ value: t.value, label: t.label }))];
    },
    [config]
  );

  return useMemo(
    () => ({
      config,
      existsOnDisk,
      availableLoras,
      availablePalettes,
      provenance,
      loading,
      saving,
      dirty,
      setConfig,
      saveConfig,
      refresh,
      refreshProvenance: () => refreshProvenance(),
      getTargetTiers,
    }),
    [
      config,
      existsOnDisk,
      availableLoras,
      availablePalettes,
      provenance,
      loading,
      saving,
      dirty,
      setConfig,
      saveConfig,
      refresh,
      refreshProvenance,
      getTargetTiers,
    ]
  );
}
