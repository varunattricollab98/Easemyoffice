import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient, useMutation } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { NAV_TREE, visibleNodes } from "@/lib/nav";
import { useSidebarLayout } from "@/lib/use-sidebar-layout";
import { editableItems, isFixedNav, placementFor, settingsPages, sidebarKey, normalizeLayout, type SidebarAudience, type SidebarLayout } from "@/lib/sidebar-layout";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";

export function AdditionalPages() {
  const {roles,isAdmin}=useAuth();
  const layout=useSidebarLayout();
  const pages=settingsPages(visibleNodes(NAV_TREE,roles,isAdmin),layout.data??{});
  return <Card><CardHeader><CardTitle className="text-base">Additional Pages</CardTitle><CardDescription>Pages moved here by your administrator.</CardDescription></CardHeader><CardContent className="space-y-2">
    {layout.isError?<p className="text-sm text-destructive">Could not load navigation preferences.</p>:layout.isFetching&&!layout.data?<p className="text-sm text-muted-foreground">Loading…</p>:pages.length?pages.map(p=><Link key={p.to} to={p.to} className="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm hover:bg-muted"><p.icon className="h-4 w-4"/>{p.label}</Link>):<p className="text-sm text-muted-foreground">No additional pages. Your normal navigation remains available.</p>}
  </CardContent></Card>;
}
export function SidebarCustomization() {
  const {isAdmin}=useAuth();
  const [audience,setAudience]=useState<SidebarAudience>("admin");
  if(!isAdmin)return null;
  return <><div className="flex gap-2"><Button variant={audience==="admin"?"default":"outline"} onClick={()=>setAudience("admin")}>Admin sidebar</Button><Button variant={audience==="sales"?"default":"outline"} onClick={()=>setAudience("sales")}>Sales team sidebar</Button></div><LayoutEditor key={audience} audience={audience}/></>;
}
function LayoutEditor({audience}:{audience:SidebarAudience}) {
  const {user}=useAuth();
  const qc=useQueryClient();
  const layout=useSidebarLayout(audience);
  const [draft,setDraft]=useState<SidebarLayout|null>(null);
  const [search,setSearch]=useState("");
  const current=draft??layout.data??{};
  const save=useMutation({
    mutationFn:async()=>{
      if(!user)throw new Error("Sign in again");
      const {error}=await supabase.from("app_settings").upsert({key:sidebarKey(audience),value:normalizeLayout(current),updated_by:user.id,updated_at:new Date().toISOString()},{onConflict:"key"});
      if(error)throw error;
    },
    onSuccess:async()=>{
      await qc.invalidateQueries({queryKey:["sidebar-layout"]});
      setDraft(null);toast.success("Sidebar preferences saved");
    },
    onError:()=>toast.error("Unable to save sidebar preferences."),
  });
  const ready=layout.isSuccess&&!save.isPending;
  const items=editableItems(audience).filter(p=>p.label.toLowerCase().includes(search.toLowerCase())||p.to.includes(search.toLowerCase()));
  return <Card><CardHeader><CardTitle className="text-base">Customize {audience==="admin"?"admin":"sales team"} navigation</CardTitle><CardDescription>Shared across the selected team and devices. Select the pages to keep in the sidebar. Unchecked pages move to Settings → Additional Pages. Dashboard, Settings and Attendance always remain available.</CardDescription></CardHeader><CardContent className="space-y-3">
    {layout.isError&&<p className="text-sm text-destructive">Could not load saved settings. No changes can be saved until they load.</p>}
    <Input placeholder="Find a page…" value={search} onChange={e=>setSearch(e.target.value)}/>
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={!ready} onClick={()=>setDraft({})}>Select all</Button>
      <Button size="sm" variant="outline" disabled={!ready} onClick={()=>setDraft(Object.fromEntries(editableItems(audience).filter(p=>!isFixedNav(p.to)).map(p=>[p.to,"settings" as const])))}>Deselect all</Button>
      <span className="text-xs text-muted-foreground">{editableItems(audience).filter(p=>placementFor(current,p.to)==="sidebar").length} of {editableItems(audience).length} selected</span>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">{items.map(p=><label key={p.to} className="flex items-center gap-3 rounded-lg border p-3 cursor-pointer"><Checkbox checked={placementFor(current,p.to)==="sidebar"} onCheckedChange={v=>setDraft(old=>({...(old??layout.data??{}),[p.to]:v===true?"sidebar":"settings"}))} disabled={!ready||isFixedNav(p.to)}/><p.icon className="h-4 w-4 shrink-0 text-muted-foreground"/><span className="min-w-0 text-sm">{p.label}{isFixedNav(p.to)&&<span className="block text-xs text-muted-foreground">Always visible</span>}</span></label>)}</div>
    <p className="text-xs text-muted-foreground">Unchecked pages remain accessible in Additional Pages. Existing permissions do not change.</p>
    <div className="flex flex-wrap gap-2"><Button disabled={!ready||draft===null} onClick={()=>save.mutate()}>Save layout</Button><Button variant="outline" disabled={!ready} onClick={()=>setDraft({})}>Restore defaults</Button><Button variant="ghost" disabled={save.isPending||draft===null} onClick={()=>setDraft(null)}>Discard changes</Button></div>
  </CardContent></Card>;
}
