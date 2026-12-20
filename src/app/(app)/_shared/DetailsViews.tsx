import { ButtonLink } from "@/ui/components/Button";
import { Icon } from "@/ui/icons";
import { TabLinks } from "../_personnel/TabLinks";

/**
 * The List, Calendar and Map tabs of Details, each keeping the filters in `query`, and New detail beside them for
 * those who may add one (`canAdd`: coordinators, admins and vendor managers), on every view.
 */
export function DetailsViews({ current, query, canAdd }: Readonly<{ current: "list" | "calendar" | "map"; query: string; canAdd: boolean }>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <TabLinks
        label="Details views"
        current={current}
        items={[
          { key: "list", label: "List", href: `/jobs?${query}` },
          { key: "calendar", label: "Calendar", href: `/calendar?${query}` },
          { key: "map", label: "Map", href: `/map?${query}` },
        ]}
      />
      {canAdd ? (
        <ButtonLink href="/jobs/new">
          <Icon name="plus" size={20} />
          New detail
        </ButtonLink>
      ) : null}
    </div>
  );
}
