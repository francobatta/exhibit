// Setting a media tool's path by hand through the folder browser, in Settings and on first run.

import { useQueryClient } from "@tanstack/react-query";
import { t } from "@/i18n";
import * as api from "@/lib/api";
import { plain } from "@/lib/api";
import { keys } from "@/lib/queries";
import { useBrowse } from "./FolderBrowser";
import { toast } from "./ui/toast";

/** Opens the browser on `.exe` files for `tool`, and sets the path picked. */
export function useSetToolPath() {
  const client = useQueryClient();
  const { browser, browse } = useBrowse();
  const set = (tool: api.Tool, path: string | null) =>
    api.setToolPath(tool, path).then(
      () => client.invalidateQueries({ queryKey: keys.tools }),
      (e: unknown) => toast(plain(e)),
    );
  const choose = (tool: api.Tool) =>
    browse({
      mode: "exe",
      title: t("tools.whereIs", { tool }),
      placeholder: t("tools.typePath", { tool }),
      onPick: (path) => void set(tool, path),
    });
  return { browser, choose, set };
}
