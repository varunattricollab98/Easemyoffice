import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { normalizeLayout, sidebarKey, layoutAudience, type SidebarAudience } from "@/lib/sidebar-layout";
export function useSidebarLayout(audience?: SidebarAudience) {
  const { user, isAdmin, roles } = useAuth();
  const scope = audience ?? layoutAudience(roles,isAdmin);
  return useQuery({
    queryKey: ["sidebar-layout", user?.id, scope],
    enabled: !!user && !!scope && (!audience || isAdmin),
    staleTime: 15_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      if (!scope) return {};
      const {data,error}=await supabase.from("app_settings").select("value").eq("key",sidebarKey(scope)).maybeSingle();
      if(error)throw error;
      return normalizeLayout(data?.value);
    },
  });
}
