-- Only the non-sensitive sales navigation preference is shared with sales users.
create policy app_settings_read_sales_sidebar on public.app_settings
for select to authenticated
using (key = 'org.sidebar_layout.sales' and public.has_role((select auth.uid()), 'sales'::public.app_role));
