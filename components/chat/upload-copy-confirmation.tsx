"use client"

import { useTranslations } from "next-intl"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"

export type UploadCopyChoice = { name: string; accept: () => void }

/** A missing server receipt cannot answer whether a prior close committed. */
export function UploadCopyConfirmation({ choice, dismiss }: { choice: UploadCopyChoice; dismiss: () => void }) {
  const t = useTranslations("composer")
  return (
    <AlertDialog open onOpenChange={open => { if (!open) dismiss() }}>
      <AlertDialogContent className="max-w-[min(26rem,calc(100vw-2rem))] gap-5 p-5">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("uploadCopyTitle")}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {t("uploadCopyWarning", { name: choice.name })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel>{t("uploadCopyCancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={choice.accept}>{t("uploadCopyAccept")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
