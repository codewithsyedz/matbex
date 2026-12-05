import { useTranslation } from "react-i18next";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useChartOfAccounts, type AccountType } from "@/hooks/useChartOfAccounts";

/** Chart account picker for the other side of a bank entry (never the bank account itself). */
export function AccountPicker({ value, onChange, excludeId, types }: {
  value: string;
  onChange: (id: string) => void;
  excludeId: string;
  types?: AccountType[];
}) {
  const { t } = useTranslation();
  const { accounts } = useChartOfAccounts();
  const options = accounts
    .filter((a) => a.is_active !== false && a.id !== excludeId && (!types || types.includes(a.account_type)))
    .sort((a, b) => a.account_code.localeCompare(b.account_code));
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger><SelectValue placeholder={t("bankRec.post.chooseAccount")} /></SelectTrigger>
      <SelectContent className="max-h-72">
        {options.map((a) => <SelectItem key={a.id} value={a.id}>{a.account_code} · {a.account_name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
