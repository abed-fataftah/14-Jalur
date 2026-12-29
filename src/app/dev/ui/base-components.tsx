"use client";

import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CopyIcon, PencilIcon, XIcon } from "lucide-react";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { StatusChip } from "@/components/status-chip";
import { TextLink } from "@/components/text-link";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { Progress, ProgressLabel } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { GallerySection } from "./gallery-section";
import { SAMPLE_PLAYERS } from "./sample-data";

const CODE_SLOTS = [0, 1, 2, 3, 4, 5] as const;
const FORMATIONS = ["2-3-1", "3-2-1", "3-1-2"] as const;
const FORMATS = ["five", "seven", "eleven"] as const;

/** Every base component in its main states, for review and for the size tests. */
export function BaseComponents() {
  const t = useTranslations();
  const ids = {
    name: useId(),
    nameError: useId(),
    phone: useId(),
    phoneHelp: useId(),
    format: useId(),
    notify: useId(),
    progress: useId(),
  };
  const [sheetOpen, setSheetOpen] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const formatItems = FORMATS.map((format) => ({
    value: format,
    label: t(`gallery.sample.formats.${format}`),
  }));

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
      <GallerySection title={t("gallery.sections.buttons")}>
        <div className="flex flex-wrap items-center gap-3">
          <Button data-testid="button-primary">
            {t("gallery.sample.book")}
          </Button>
          <Button variant="secondary">{t("gallery.sample.copy")}</Button>
          <Button variant="ghost">{t("gallery.sample.cancel")}</Button>
          <Button variant="danger">{t("gallery.sample.leave")}</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled>{t("gallery.sample.full")}</Button>
          <Button loading>{t("gallery.sample.saving")}</Button>
          <Button size="dense" variant="secondary">
            {t("gallery.sample.dense")}
          </Button>
        </div>
      </GallerySection>

      <GallerySection title={t("gallery.sections.fields")}>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.phone} className="type-label">
            {t("gallery.sample.phone")}
          </label>
          <Input
            id={ids.phone}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            aria-describedby={ids.phoneHelp}
            data-testid="input-default"
          />
          <p id={ids.phoneHelp} className="text-text-muted type-small">
            {t("gallery.sample.phoneHelp")}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.name} className="type-label">
            {t("gallery.sample.displayName")}
          </label>
          <Input
            id={ids.name}
            aria-invalid
            aria-describedby={ids.nameError}
            defaultValue={SAMPLE_PLAYERS[1]?.name}
          />
          <p id={ids.nameError} className="text-danger type-small">
            {t("gallery.sample.nameTaken")}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <span id={ids.format} className="type-label">
            {t("gallery.sample.format")}
          </span>
          <Select items={formatItems} defaultValue="seven">
            <SelectTrigger aria-labelledby={ids.format}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {formatItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      </GallerySection>

      {/* Full width on a phone, as on the sign in page, so the boxes keep 50 by 56. */}
      <GallerySection
        title={t("gallery.sections.code")}
        className="max-md:-mx-(--j-gutter-phone) max-md:rounded-none max-md:border-x-0 max-md:px-(--j-gutter-phone)"
      >
        <InputOTP maxLength={6} aria-label={t("gallery.sample.code")}>
          <InputOTPGroup>
            {CODE_SLOTS.map((index) => (
              <InputOTPSlot key={index} index={index} data-testid="otp-slot" />
            ))}
          </InputOTPGroup>
        </InputOTP>
      </GallerySection>

      <GallerySection title={t("gallery.sections.chips")}>
        <ToggleGroup
          aria-label={t("gallery.sample.formation")}
          defaultValue={[FORMATIONS[0]]}
        >
          {FORMATIONS.map((formation) => (
            <ToggleGroupItem key={formation} value={formation}>
              {formation}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </GallerySection>

      <GallerySection title={t("gallery.sections.switches")}>
        <label className="flex min-h-11 items-center gap-3">
          <Switch defaultChecked aria-labelledby={ids.notify} />
          <span id={ids.notify}>{t("gallery.sample.notify")}</span>
        </label>
      </GallerySection>

      <GallerySection title={t("gallery.sections.status")}>
        <div className="flex flex-wrap items-center gap-2" data-testid="badges">
          <StatusChip kind="open" />
          <StatusChip kind="full" />
          <StatusChip kind="cancelled" />
          <StatusChip kind="in" />
          <StatusChip kind="waiting" />
          <StatusChip kind="offered" />
        </div>
      </GallerySection>

      <GallerySection title={t("gallery.sections.progress")}>
        <Progress
          value={9}
          max={14}
          aria-labelledby={ids.progress}
          data-testid="progress"
        >
          <ProgressLabel id={ids.progress}>
            {t("gallery.sample.filled", { count: 9, limit: 14 })}
          </ProgressLabel>
        </Progress>
      </GallerySection>

      <GallerySection title={t("gallery.sections.links")}>
        <p>
          <TextLink href="/">{t("gallery.sample.link")}</TextLink>
        </p>
      </GallerySection>

      <GallerySection
        title={t("gallery.sections.table")}
        className="lg:col-span-2"
      >
        <Table>
          <TableCaption>{t("gallery.sample.tableCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("gallery.sample.name")}</TableHead>
              <TableHead scope="col">{t("gallery.sample.position")}</TableHead>
              <TableHead scope="col">{t("gallery.sample.paid")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {SAMPLE_PLAYERS.map((player) => (
              <TableRow key={player.name} data-testid="table-row">
                <TableCell className="font-semibold">{player.name}</TableCell>
                <TableCell>{t(`role.${player.spotRole}`)}</TableCell>
                <TableCell>
                  <Badge variant={player.paid ? "success" : "warning"}>
                    {player.paid
                      ? t("gallery.sample.paidYes")
                      : t("gallery.sample.paidNo")}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </GallerySection>

      <GallerySection
        title={t("gallery.sections.overlays")}
        className="lg:col-span-2"
      >
        <div className="flex flex-wrap items-center gap-3">
          <Dialog>
            <DialogTrigger render={<Button variant="secondary" />}>
              {t("gallery.sample.openDialog")}
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("gallery.sample.openDialog")}</DialogTitle>
                <DialogDescription>
                  {t("gallery.sample.dialogBody")}
                </DialogDescription>
              </DialogHeader>
            </DialogContent>
          </Dialog>

          <Button variant="secondary" onClick={() => setSheetOpen(true)}>
            {t("gallery.sample.openSheet")}
          </Button>
          <ResponsiveSheet
            open={sheetOpen}
            onOpenChange={setSheetOpen}
            title={t("gallery.sample.sheetTitle")}
          >
            <p className="text-text-muted">{t("gallery.sample.sheetBody")}</p>
          </ResponsiveSheet>

          <AlertDialog>
            <AlertDialogTrigger render={<Button variant="danger" />}>
              {t("gallery.sample.leave")}
            </AlertDialogTrigger>
            <AlertDialogContent initialFocus={cancelRef}>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t("gallery.sample.confirmTitle")}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {t("gallery.sample.confirmBody")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel ref={cancelRef}>
                  {t("gallery.sample.stay")}
                </AlertDialogCancel>
                <AlertDialogAction>
                  {t("gallery.sample.leave")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="secondary" />}>
              {t("gallery.sample.menu")}
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuGroup>
                <DropdownMenuItem>
                  <CopyIcon aria-hidden="true" />
                  {t("gallery.sample.copy")}
                </DropdownMenuItem>
                <DropdownMenuItem>
                  <PencilIcon aria-hidden="true" />
                  {t("gallery.sample.menuEdit")}
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem variant="destructive">
                  <XIcon aria-hidden="true" />
                  {t("gallery.sample.menuCancel")}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            variant="ghost"
            onClick={() => toast.success(t("gallery.sample.toast"))}
          >
            {t("gallery.sample.showToast")}
          </Button>
        </div>
      </GallerySection>
    </div>
  );
}
