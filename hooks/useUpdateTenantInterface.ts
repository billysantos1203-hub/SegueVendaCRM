"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { InterfaceSettings } from "@/lib/navigation/interface";

export function useUpdateTenantInterface(id: string) {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useCallback(async (interface_settings: InterfaceSettings) => {
    try {
      await apiClient.patch(`/api/v1/admin/tenants/${id}`, { interface_settings });
      void queryClient.invalidateQueries({ queryKey: ["admin", "tenant", id] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "tenants"] });
      router.refresh();
      return { ok: true as const };
    } catch (err) {
      if (err instanceof ApiError) {
        return {
          ok: false as const,
          code: err.code,
          error: err.semEnvelope ? "" : err.message,
        };
      }
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  }, [id, queryClient, router]);
}
