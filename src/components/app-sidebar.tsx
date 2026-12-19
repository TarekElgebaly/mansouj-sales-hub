import { Link, useRouterState } from "@tanstack/react-router";
import {
  LayoutDashboard,
  ShoppingBag,
  Users,
  Package,
  MapPin,
  Sparkles,
  RefreshCw,
  FileUp,
  Settings as SettingsIcon,
  LogOut,
  HeartHandshake,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { supabase } from "@/integrations/supabase/client";
import { lockFinanceSession } from "@/hooks/use-finance-lock";
import { GROWTH_TABS } from "@/components/growth/tabs";

const items = [
  { title: "Dashboard", url: "/dashboard", icon: LayoutDashboard },
  { title: "Orders", url: "/orders", icon: ShoppingBag },
  { title: "Customers", url: "/customers", icon: Users },
  { title: "Inventory", url: "/inventory", icon: Package },
  { title: "Areas", url: "/areas", icon: MapPin },
  { title: "AI CFO", url: "/ai-cfo", icon: Sparkles },
] as const;

const integrations = [
  { title: "Shopify Sync", url: "/shopify", icon: RefreshCw },
  { title: "Airtable Import", url: "/import", icon: FileUp },
  { title: "Settings", url: "/settings", icon: SettingsIcon },
] as const;

export function AppSidebar() {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const path = useRouterState({ select: (r) => r.location.pathname });
  const growthTab = useRouterState({
    select: (r) => (r.location.search as { tab?: string }).tab ?? "overview",
  });
  const inGrowth = path.startsWith("/growth");

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <div className="flex items-center gap-2 px-2 py-3">
          <div className="h-8 w-8 rounded-md bg-primary text-primary-foreground grid place-items-center font-bold">
            M
          </div>
          {!collapsed && (
            <div className="flex flex-col leading-tight">
              <span className="font-semibold text-sm">Mansouj</span>
              <span className="text-[10px] text-muted-foreground">Sales Primary</span>
            </div>
          )}
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Operations</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((it) => (
                <SidebarMenuItem key={it.url}>
                  <SidebarMenuButton asChild isActive={path.startsWith(it.url)}>
                    <Link to={it.url}>
                      <it.icon className="h-4 w-4" />
                      {!collapsed && <span>{it.title}</span>}
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>Customer Growth · العملاء والاحتفاظ</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {(collapsed || !inGrowth ? GROWTH_TABS.slice(0, 1) : GROWTH_TABS).map((g, i) => (
                <SidebarMenuItem key={g.id}>
                  <SidebarMenuButton
                    asChild
                    isActive={inGrowth && (growthTab === g.id || (!inGrowth && i === 0))}
                  >
                    <Link to="/growth" search={{ tab: g.id }}>
                      {i === 0 ? <HeartHandshake className="h-4 w-4" /> : <span className="w-4" />}
                      {!collapsed && (
                        <span>{i === 0 && !inGrowth ? "Customer Growth & Retention" : g.en}</span>
                      )}
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>System</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {integrations.map((it) => (
                <SidebarMenuItem key={it.url}>
                  <SidebarMenuButton asChild isActive={path.startsWith(it.url)}>
                    <Link to={it.url}>
                      <it.icon className="h-4 w-4" />
                      {!collapsed && <span>{it.title}</span>}
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              onClick={async () => {
                lockFinanceSession();
                await supabase.auth.signOut();
                window.location.href = "/auth";
              }}
            >
              <LogOut className="h-4 w-4" />
              {!collapsed && <span>Sign out</span>}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
