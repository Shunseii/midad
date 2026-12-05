import { Menu } from "@base-ui/react/menu";
import { Highlighter, type LucideIcon } from "lucide-react";
import { Fragment, useMemo } from "react";
import { HIGHLIGHT_COLORS, type HighlightColor } from "../../../shared/annotations";
import { MARK_BG } from "./page-view";
import { cx } from "./ui";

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
  /** The selection's colour row, as in the selection toolbar. */
  onHighlight?: (color: HighlightColor) => void;
  items: PageMenuItem[];
}

const MENU_ITEM =
  "flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm outline-hidden transition-colors duration-press ease-out select-none data-highlighted:bg-surface-2 [&_svg]:size-4 [&_svg]:shrink-0";

const COLOR_NAMES: Record<HighlightColor, string> = { yellow: "yellow", green: "green", pink: "pink", blue: "blue" };

/**
 * The page's right-click menu, opened at the pointer. Base UI gives it arrow keys, Enter, Esc and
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
    <Menu.Root
      open={open}
      onOpenChange={onOpenChange}
      modal={false}
      onOpenChangeComplete={(opened) => {
        if (opened) return;
        // Once the popup has gone, and unless what was picked moved focus on (into the note editor, say).
        requestAnimationFrame(() => {
          const lost = document.activeElement === document.body || document.activeElement === null;
          if (lost) returnFocus()?.focus({ preventScroll: true });
        });
      }}
    >
      <Menu.Portal>
        <Menu.Positioner anchor={anchor} side="bottom" align="start" sideOffset={2} collisionPadding={8} className="isolate z-50">
          <Menu.Popup
            aria-label="Page actions"
            data-page-menu
            // Base UI would hand focus to the first control inside the page; it goes back to the page itself instead.
            finalFocus={false}
            className="flex w-58 origin-(--transform-origin) flex-col gap-0.5 rounded-xl bg-surface-3 p-1 text-ink shadow-float outline-hidden duration-pop ease-out data-closed:duration-pop-exit data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:data-open:zoom-in-100 motion-reduce:data-closed:zoom-out-100"
          >
            {groups.map((group, i) => (
              <Fragment key={group.label ?? i}>
                {i > 0 && <Menu.Separator className="my-1 h-px bg-line" />}
                <Menu.Group className="flex flex-col gap-0.5">
                  {group.label && (
                    <Menu.GroupLabel data-group-label className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-0.5 text-overline font-semibold tracking-wider text-ink-3 uppercase select-none">
                      {group.mark && <span aria-hidden className={cx("size-2 rounded-full", MARK_BG[group.mark])} />}
                      {group.label}
                    </Menu.GroupLabel>
                  )}
                  {group.onHighlight && <ColorRow onHighlight={group.onHighlight} />}
                  {group.items.map((item) => (
                    <Menu.Item key={item.label} onClick={item.onSelect} className={cx(MENU_ITEM, item.danger ? "text-danger" : "[&_svg]:text-ink-2")}>
                      <item.icon aria-hidden />
                      {item.label}
                    </Menu.Item>
                  ))}
                </Menu.Group>
              </Fragment>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};

const ColorRow = ({ onHighlight }: { onHighlight: (color: HighlightColor) => void }) => (
  <div className="flex items-center gap-2.5 px-2.5 py-1.5 text-sm select-none">
    <Highlighter aria-hidden className="size-4 shrink-0 text-ink-2" />
    <span className="flex-1">Highlight</span>
    {HIGHLIGHT_COLORS.map((color) => (
      <Menu.Item
        key={color}
        aria-label={`Highlight ${COLOR_NAMES[color]}`}
        onClick={() => onHighlight(color)}
        className={cx(
          "size-5 shrink-0 rounded-full ring-1 ring-line ring-offset-surface-3 outline-hidden transition-[box-shadow] duration-pop ease-out data-highlighted:ring-2 data-highlighted:ring-ink-3 data-highlighted:ring-offset-2",
          MARK_BG[color],
        )}
      />
    ))}
  </div>
);
