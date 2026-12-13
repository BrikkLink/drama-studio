import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicUser } from "@drama/shared";
import { api, ApiError } from "./api";

export function useSession() {
  return useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      try {
        return (await api.get<{ user: PublicUser }>("/api/auth/me")).user;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return async () => {
    await api.post("/api/auth/logout");
    qc.clear();
    qc.setQueryData(["me"], null);
  };
}
