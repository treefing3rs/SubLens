import type { AgyModelInfo } from '@/core/types';

export type ModelVendor = 'gemini' | 'claude' | 'orchestrator' | 'other';

export interface ModelVariant {
  id: string;
  label: string;
  effort: string;
}

export interface ModelFamilyGroup {
  family: string;
  vendor: ModelVendor;
  variants: ModelVariant[];
}

const EFFORT_ORDER: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
};

function detectVendor(name: string): ModelVendor {
  const low = name.toLowerCase();
  if (low.includes('orchestrator')) return 'orchestrator';
  if (low.includes('claude')) return 'claude';
  if (low.includes('gemini')) return 'gemini';
  return 'other';
}

/**
 * Parses flat model entries like "Gemini 2.5 Pro (High)" or "Claude Sonnet 4 (Medium)"
 * into grouped families with ordered thinking-effort variants.
 */
export function groupModelsByFamily(models: AgyModelInfo[]): ModelFamilyGroup[] {
  const map = new Map<string, ModelFamilyGroup>();

  for (const m of models) {
    const match = m.label.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    const family = match ? match[1].trim() : m.label.trim();
    const effort = match ? match[2].trim() : 'Default';

    let group = map.get(family);
    if (!group) {
      group = {
        family,
        vendor: detectVendor(family),
        variants: [],
      };
      map.set(family, group);
    }
    if (!group.variants.some((v) => v.id === m.id)) {
      group.variants.push({ id: m.id, label: m.label, effort });
    }
  }

  for (const group of map.values()) {
    group.variants.sort((a, b) => {
      const oa = EFFORT_ORDER[a.effort.toLowerCase()] ?? 99;
      const ob = EFFORT_ORDER[b.effort.toLowerCase()] ?? 99;
      if (oa !== ob) return oa - ob;
      return a.effort.localeCompare(b.effort);
    });
  }

  return Array.from(map.values());
}

export function splitModelDisplay(
  models: AgyModelInfo[],
  modelId: string,
): { family: string; effort: string; vendor: ModelVendor } {
  const found = models.find((m) => m.id === modelId);
  const label = found?.label || modelId;
  const match = label.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const family = match ? match[1].trim() : label;
  const effort = match ? match[2].trim() : '';
  return { family, effort, vendor: detectVendor(family) };
}
