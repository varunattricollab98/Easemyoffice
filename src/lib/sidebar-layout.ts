import { flattenNodes, isNavGroup, NAV_TREE, visibleNodes, type NavNode, type NavGroup } from "@/lib/nav";
import type { AppRole } from "@/lib/auth";
export type Placement = "sidebar" | "settings" | "hidden";
export type SidebarLayout = Record<string, Placement>;
export type SidebarAudience = "admin" | "sales";
const FIXED = new Set(["/dashboard", "/settings", "/attendance"]);
export const isFixedNav = (path: string) => FIXED.has(path);
export const sidebarKey = (audience: SidebarAudience) => "org.sidebar_layout." + audience;
export function layoutAudience(roles: AppRole[], isAdmin: boolean): SidebarAudience | null {
  return isAdmin ? "admin" : roles.includes("sales") ? "sales" : null;
}
export function editableItems(audience: SidebarAudience) {
  return flattenNodes(visibleNodes(NAV_TREE, ["sales"], audience === "admin"));
}
export function normalizeLayout(value: unknown): SidebarLayout {
  const result: SidebarLayout = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return result;
  for (const item of flattenNodes(NAV_TREE)) {
    if (isFixedNav(item.to)) continue;
    const v = (value as Record<string, unknown>)[item.to];
    if (v === "settings" || v === "hidden") result[item.to] = "settings";
  }
  return result;
}
export function placementFor(layout: SidebarLayout, path: string): Placement {
  return isFixedNav(path) ? "sidebar" : layout[path] ?? "sidebar";
}
// Role-filter first. The placement preference never grants route access.
export function filterSidebar(nodes: NavNode[], layout: SidebarLayout): NavNode[] {
  const result: NavNode[] = [];
  for (const node of nodes) {
    if (isNavGroup(node)) {
      const children = node.children.filter(c => placementFor(layout,c.to)==="sidebar");
      if (children.length) result.push({...node,children} as NavGroup);
    } else if (placementFor(layout,node.to)==="sidebar") result.push(node);
  }
  return result;
}
export function settingsPages(nodes: NavNode[], layout: SidebarLayout) {
  return flattenNodes(nodes).filter(item=>placementFor(layout,item.to)==="settings");
}
