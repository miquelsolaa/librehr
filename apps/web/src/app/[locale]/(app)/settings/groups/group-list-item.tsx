import { useTranslations } from "next-intl";
import { FolderKanban } from "lucide-react";
import { Badge, Button } from "@librehr/ui";
import type { OrgGroup } from "@librehr/contracts";

const KIND_LABEL = {
  project: "kindProject",
  area: "kindArea",
  team: "kindTeam",
} as const;

export function GroupListItem({
  group: g,
  parentName,
  onEdit,
  onArchive,
}: {
  group: OrgGroup;
  parentName: string | null;
  onEdit: (group: OrgGroup) => void;
  onArchive: (group: OrgGroup) => void;
}) {
  const t = useTranslations("orgGroups");
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-input bg-primary/10 text-primary">
          <FolderKanban className="h-4 w-4" aria-hidden="true" />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-foreground">{g.name}</h3>
          <span className="text-xs text-muted-foreground">
            {t(KIND_LABEL[g.kind])}
            {parentName ? ` · ${t("inArea", { area: parentName })}` : ""}
          </span>
          {g.description && (
            <p className="text-xs text-muted-foreground">{g.description}</p>
          )}
        </div>
      </div>
      {g.archivedAt ? (
        <Badge variant="outline">{t("archivedBadge")}</Badge>
      ) : (
        <div className="flex gap-2">
          <Button
            variant="outline"
            aria-label={t("editLabel", { name: g.name })}
            onClick={() => onEdit(g)}
          >
            {t("edit")}
          </Button>
          <Button
            variant="outline"
            aria-label={t("archiveLabel", { name: g.name })}
            onClick={() => onArchive(g)}
          >
            {t("archive")}
          </Button>
        </div>
      )}
    </li>
  );
}
