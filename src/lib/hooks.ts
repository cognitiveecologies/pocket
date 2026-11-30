import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import * as api from './api.ts';

export function usePockets() {
  return useQuery({ queryKey: ['pockets'], queryFn: api.listPockets });
}

export function useCreatePocket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.createPocket,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pockets'] }),
  });
}

export function useScraps(params: { pocketId?: string | null; q?: string; kind?: string; order?: 'newest' | 'oldest'; limit?: number }) {
  return useQuery({
    queryKey: ['scraps', params],
    queryFn: () => api.listScraps(params),
  });
}

export function useSuggestedLenses(pocketId: string | null) {
  return useQuery({
    queryKey: ['suggested-lenses', pocketId],
    queryFn: () => api.suggestedLenses(pocketId!),
    enabled: !!pocketId,
    staleTime: 60_000,
  });
}

export function useSavedLenses(pocketId: string | null) {
  return useQuery({
    queryKey: ['saved-lenses', pocketId],
    queryFn: () => api.listLenses(pocketId, 'saved'),
  });
}

export function useMapData(pocketId: string | null) {
  return useQuery({
    queryKey: ['map', pocketId],
    queryFn: () => api.getMap(pocketId),
    refetchInterval: 30_000,
  });
}

export function useRunSummary() {
  return useQuery({ queryKey: ['runs'], queryFn: api.getRunSummary, refetchInterval: 15_000 });
}

export function useHealth() {
  return useQuery({ queryKey: ['health'], queryFn: api.getHealth, refetchInterval: 20_000 });
}
