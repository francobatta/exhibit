// A short menu of what can be done to one thing (a folder), set beside the control it was opened
// from: UI SDK menu parts inside a modal FocusScope, as the item menu is. Back closes it and focus
// returns to that control; the choice runs once the menu has closed, so a dialog it opens returns
// focus there too.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Menu, MenuContent, MenuGroup, MenuItem, MenuLabel, createMenuController } from "@/components/ui/menu";
import { FocusScope } from "@/focus/react";
import { remPx, rems } from "@/lib/motion";

export interface Choice {
  id: string;
  label: string;
  run: () => void;
}

export function ChoiceMenu({
  title,
  choices,
  anchor,
  onClose,
}: {
  title: string;
  choices: Choice[];
  /** The control it opens beside; null while it is closed. */
  anchor: HTMLElement | null;
  onClose: () => void;
}) {
  const [menu] = useState(() => createMenuController());
  const open = anchor !== null;
  const chosen = useRef<Choice | null>(null);
  const latest = useRef({ choices, onClose });
  useLayoutEffect(() => {
    latest.current = { choices, onClose };
  });

  // As the item menu: the dialog opens on the commit after mounting, and the menu a frame after
  // that, once its items can take focus.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(open);
    if (!open) menu.close();
  }, [open, menu]);
  useEffect(() => {
    if (!open || !shown) return;
    const frame = requestAnimationFrame(() => {
      void menu.open({ anchor: anchor ?? undefined }).then(() => latest.current.onClose());
    });
    return () => cancelAnimationFrame(frame);
  }, [open, shown, anchor, menu]);

  return (
    <FocusScope
      id="choice-menu"
      modal
      open={shown}
      label={title}
      onBack={() => menu.close()}
      onClosed={() => {
        chosen.current?.run();
        chosen.current = null;
      }}
      className="fixed inset-0 bg-transparent outline-none"
    >
      <Menu
        controller={menu}
        loop={false}
        onAction={(value) => {
          chosen.current = latest.current.choices.find((c) => c.id === value) ?? null;
        }}
      >
        <MenuContent
          side="bottom"
          align="start"
          sideOffset={rems("--space-work-gap") * remPx() * 0.5}
          collisionPadding={rems("--space-work-gap") * remPx()}
          finalFocus="none"
        >
          <MenuGroup>
            <MenuLabel>{title}</MenuLabel>
            {choices.map((c) => (
              <MenuItem key={c.id} value={c.id}>
                {c.label}
              </MenuItem>
            ))}
          </MenuGroup>
        </MenuContent>
      </Menu>
    </FocusScope>
  );
}
