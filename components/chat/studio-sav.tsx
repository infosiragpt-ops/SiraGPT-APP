"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { BookOpen, X } from "lucide-react"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import type { SavField } from "@/lib/documents/model"

export function SavDictionary({ fields, cases }: { fields: readonly SavField[]; cases: number }) {
  const t = useTranslations("studio")
  const [index, setIndex] = useState(0)
  const field = fields[index]
  return <Dialog>
    <DialogTrigger asChild>
      <button type="button" className="studio-merge-trigger" data-testid="sav-dictionary">
        <BookOpen aria-hidden />{t("savDictionary")}
      </button>
    </DialogTrigger>
    <DialogContent className="studio-shell studio-transfer" data-testid="sav-details" showCloseButton={false}
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onDrop={event => { event.preventDefault(); event.stopPropagation() }}
      onPaste={event => event.stopPropagation()}>
      <div className="studio-head">
        <DialogTitle><BookOpen aria-hidden />{t("savDictionary")}</DialogTitle>
        <DialogClose asChild>
          <button type="button" aria-label={t("close")} className="studio-close"><X aria-hidden /></button>
        </DialogClose>
      </div>
      <div className="transfer-window">
        <div className="transfer-body">
          <DialogDescription>{t(field.compressed ? "savCompressedProfile" : "savProfile")} · {t("transferSize", { rows: cases, cols: fields.length })}</DialogDescription>
          <p className="studio-caption">{t("savLimits")}</p>
          <div className="transfer-settings">
            <label>{t("transferSpsName")}
              <select data-testid="sav-variable" value={index} onChange={event => setIndex(Number(event.target.value))}>
                {fields.map((item, i) => {
                  const name = item.compressed?.name ?? "v" + (i + 1)
                  return <option key={i} value={i}>{name === item.title ? name : name + " · " + item.title}</option>
                })}
              </select>
            </label>
          </div>
          <SavDescription field={field} />
          {field.labels.length > 0 && <div className="transfer-scroll" tabIndex={0} role="region" aria-label={t("savDictionary")}>
            <table>
              <thead><tr><th>{t("savCode")}</th><th>{t("savLabel")}</th></tr></thead>
              <tbody>{field.labels.map((label, i) =>
                <tr key={label}><td>{i + 1}</td><td dir="auto">{label}</td></tr>)}</tbody>
            </table>
          </div>}
        </div>
      </div>
    </DialogContent>
  </Dialog>
}

export function SavDescription({ field, header }: { field: SavField; header?: boolean }) {
  const t = useTranslations("studio")
  return <p className="studio-caption" data-testid="sav-field">
    <bdi>{field.title}</bdi> · {field.isDate ? t("savDay") : field.measure === "scale"
      ? t("savScale", { width: field.compressed?.width ?? 32, n: field.decimals })
      : field.labels.length ? t("savNominal", {
        width: field.compressed?.width ?? 8, decimals: field.decimals, n: field.labels.length,
      }) : t("savNoCodes")}
    {header && " · " + t("savFixed")}
  </p>
}

export function SavChoice({ labels, value, update }: {
  labels: readonly string[]; value: string; update: (value: string) => void
}) {
  const t = useTranslations("studio")
  return <label className="studio-choice">{t("revision")}
    <select id="studio-revision" value={value} data-testid="sav-choice"
      onChange={event => update(event.target.value)}>
      <option value="">{t("savMissing")}</option>
      {labels.map((label, i) => <option key={label} value={label}>{i + 1} · {label}</option>)}
    </select>
  </label>
}
