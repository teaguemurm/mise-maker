import { useCallback, useEffect, useState } from 'react';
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

  const refreshProvenance = useCallback(async () => {
    try {
      const resp = await fetch('/api/pipeline/provenance');
      if (resp.ok) {
        setProvenance((await resp.json()) as ProvenancePayload);
      }
    } catch {
      // ignore
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/pipeline');
      if (resp.ok) {
        const data = (await resp.json()) as PipelineApiPayload;
        setConfigState(data.config);
        setExistsOnDisk(data.existsOnDisk);
        setAvailableLoras(data.availableLoras || []);
        setAvailablePalettes(data.availablePalettes || []);
        setDirty(false);
      }
      await refreshProvenance();
    } finally {
      setLoading(false);
    }
  }, [refreshProvenance]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setConfig = useCallback((updater: (prev: PipelineConfig) => PipelineConfig) => {
    setConfigState((prev) => {
      if (!prev) return prev;
      setDirty(true);
      return updater(structuredClone(prev));
    });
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
      const filtered = list.filter((t) => {
        if (!t.enabled) return false;
        if (t.kind === 'source_local' && !src.allow_local_library) return false;
        if (t.kind === 'source_drive' && !src.allow_drive_reuse) return false;
        if (t.kind === 'source_open' && !src.allow_open_source) return false;
        if (t.kind === 'source_paid' && !src.allow_paid_packs) return false;
        if (t.kind === 'ai_gen' && !src.allow_ai_generation) return false;
        return true;
      });
      return [...base, ...filtered.map((t) => ({ value: t.value, label: t.label }))];
    },
    [config]
  );

  return {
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
  };
}
