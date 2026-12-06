import { Highlighter, type LucideIcon } from "lucide-react";
import { Fragment, useMemo } from "react";
import { HIGHLIGHT_COLORS, type HighlightColor } from "../../../shared/annotations";
import { MARK_BG } from "./page-view";
import { cx } from "./ui";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "./ui/context-menu";

export interface PageMenuItem {
  label: string;
  icon: LucideIcon;
  danger?: boolean;
  onSelect: () => void;
}

export interface PageMenuGroup {
  /** Named when the menu can hold more than one group, so two "Copy passage" items can be told apart. */
  label?: string;
  /** The highlight's colour, dotted beside the label. */
  mark?: HighlightColor;
  /** The selection's Highlight submenu, one item per colour. */
  onHighlight?: (color: HighlightColor) => void;
  items: PageMenuItem[];
}

const COLOR_NAMES: Record<HighlightColor, string> = { yellow: "Yellow", green: "Green", pink: "Pink", blue: "Blue" };

/**
 * The page's right-click menu, shadcn's context menu opened at the pointer. The reader decides when
 * it opens (only over a selection or an annotation); Base UI gives it arrow keys, Enter, Esc and
 * typeahead, and closes it on a pick or a click elsewhere.
 */
export const PageContextMenu = ({
  open,
  point,
  groups,
  onOpenChange,
  returnFocus,
}: {
  open: boolean;
  point: { x: number; y: number };
  groups: PageMenuGroup[];
  onOpenChange: (open: boolean) => void;
  /** Where focus goes once the menu has closed, unless what was picked moved it somewhere (the note editor). */
  returnFocus: () => HTMLElement | null;
}) => {
  const anchor = useMemo(() => ({ getBoundingClientRect: () => new DOMRect(point.x, point.y, 0, 0) }), [point.x, point.y]);
  return (
    <ContextMenu
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(opened) => {
        if (opened) return;
        // Once the popup has gone, and unless what was picked moved focus on (into the note editor, say).
        requestAnimationFrame(() => {
          const lost = document.activeElement === document.body || document.activeElement === null;
          if (lost) returnFocus()?.focus({ preventScroll: true });
        });
      }}
    >
      <ContextMenuContent
        anchor={anchor}
        side="bottom"
        alignOffset={0}
        collisionPadding={8}
        aria-label="Page actions"
        data-page-menu
        // Base UI would hand focus to the first control inside the page; it goes back to the page itself instead.
        finalFocus={false}
        className="w-56"
      >
        {groups.map((group, i) => (
          <Fragment key={group.label ?? i}>
            {i > 0 && <ContextMenuSeparator />}
            <ContextMenuGroup>
              {group.label && (
                <ContextMenuLabel data-group-label className="flex items-center gap-1.5">
                  {group.mark && <span aria-hidden className={cx("size-2 rounded-full", MARK_BG[group.mark])} />}
                  {group.label}
                </ContextMenuLabel>
              )}
              {group.onHighlight && <HighlightSubmenu onHighlight={group.onHighlight} />}
              {group.items.map((item) => (
                <ContextMenuItem key={item.label} variant={item.danger ? "destructive" : "default"} onClick={item.onSelect}>
                  <item.icon aria-hidden />
                  {item.label}
                </ContextMenuItem>
              ))}
            </ContextMenuGroup>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
};

const HighlightSubmenu = ({ onHighlight }: { onHighlight: (color: HighlightColor) => void }) => (
  <ContextMenuSub>
    <ContextMenuSubTrigger>
      <Highlighter aria-hidden />
      Highlight
    </ContextMenuSubTrigger>
    <ContextMenuSubContent aria-label="Highlight colours" data-page-submenu alignOffset={-4} collisionPadding={8}>
      {HIGHLIGHT_COLORS.map((color) => (
        <ContextMenuItem key={color} onClick={() => onHighlight(color)}>
          <span aria-hidden className={cx("mx-0.5 size-3 shrink-0 rounded-full ring-1 ring-line", MARK_BG[color])} />
          {COLOR_NAMES[color]}
        </ContextMenuItem>
      ))}
    </ContextMenuSubContent>
  </ContextMenuSub>
);
