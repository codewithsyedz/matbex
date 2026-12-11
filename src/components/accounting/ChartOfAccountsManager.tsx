import { toast } from "sonner";
import {
  checkPartnerFundingNotRevenue,
  explainPostingError,
  type RuleViolation,
} from "@/lib/accountPostingRules";
import { PostingRuleAlert } from "@/components/accounting/PostingRuleAlert";
import { useRecordPostingRejection } from "@/hooks/usePostingRejections";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Plus, Pencil, Trash2, Search, Lock, CircleDollarSign, Building2, Landmark, TrendingUp, ShoppingCart, Receipt, GitBranch, Eye, EyeOff } from "lucide-react";
import { useChartOfAccounts, AccountType, ChartOfAccount, ACCOUNT_CODE_RANGES } from "@/hooks/useChartOfAccounts";
import { useCurrency } from "@/hooks/useCurrency";
import { Skeleton } from "@/components/ui/skeleton";
import { ExportCoATemplateButton } from "./ExportCoATemplateButton";
import { CreateBranchSubAccountsDialog } from "./CreateBranchSubAccountsDialog";
import { AccountBranchVisibilityDialog } from "./AccountBranchVisibilityDialog";
import { useBranch } from "@/contexts/BranchContext";

const ACCOUNT_TYPE_ICONS: Record<AccountType, React.ReactNode> = {
  asset: <Building2 className="h-4 w-4" />,
  liability: <Landmark className="h-4 w-4" />,
  equity: <CircleDollarSign className="h-4 w-4" />,
  revenue: <TrendingUp className="h-4 w-4" />,
  cogs: <ShoppingCart className="h-4 w-4" />,
  expense: <Receipt className="h-4 w-4" />,
};

const ACCOUNT_TYPE_COLORS: Record<AccountType, string> = {
  asset: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  liability: 'bg-red-500/10 text-red-700 dark:text-red-400',
  equity: 'bg-purple-500/10 text-purple-700 dark:text-purple-400',
  revenue: 'bg-green-500/10 text-green-700 dark:text-green-400',
  cogs: 'bg-orange-500/10 text-orange-700 dark:text-orange-400',
  expense: 'bg-yellow-500/10 text-yellow-700 dark:text-yellow-400',
};

export function ChartOfAccountsManager() {
  const { accounts, accountsByType, isLoading, createAccount, updateAccount, deleteAccount, visibleBranchIdsFor } = useChartOfAccounts();
  const { format: formatCurrency } = useCurrency();
  const { branches } = useBranch();
  const { t } = useTranslation();
  const typeLabel = (type: AccountType) => t(`coa.types.${type}`);
  
  const [searchTerm, setSearchTerm] = useState("");
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<ChartOfAccount | null>(null);
  const [branchSubAccountParent, setBranchSubAccountParent] = useState<ChartOfAccount | null>(null);
  const [visibilityAccount, setVisibilityAccount] = useState<ChartOfAccount | null>(null);
  const [ruleViolation, setRuleViolation] = useState<RuleViolation | null>(null);
  const recordRejection = useRecordPostingRejection();
  
  // Form state
  const [formData, setFormData] = useState({
    account_code: "",
    account_name: "",
    account_type: "asset" as AccountType,
    description: "",
    is_system_account: false,
  });

  const filteredAccounts = accounts.filter(account =>
    account.account_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    account.account_code.includes(searchTerm)
  );

  const filteredByType = filteredAccounts.reduce((acc, account) => {
    if (!acc[account.account_type]) {
      acc[account.account_type] = [];
    }
    acc[account.account_type].push(account);
    return acc;
  }, {} as Record<AccountType, ChartOfAccount[]>);

  const resetForm = () => {
    setFormData({
      account_code: "",
      account_name: "",
      account_type: "asset",
      description: "",
      is_system_account: false,
    });
  };

  const handleCreate = async () => {
    setRuleViolation(null);
    const partnerViolation = checkPartnerFundingNotRevenue([
      {
        account_code: formData.account_code,
        account_name: formData.account_name,
        account_type: formData.account_type,
      },
    ]);
    if (partnerViolation) {
      setRuleViolation(partnerViolation);
      recordRejection(partnerViolation, {
        source: "chart_of_accounts",
        origin: "client",
        entityType: "chart_of_accounts",
        fields: [
          { field: "account_code", label: "Account code", value: formData.account_code },
          { field: "account_name", label: "Account name", value: formData.account_name },
          { field: "account_type", label: "Account type", value: formData.account_type },
        ],
        values: { action: "create" },
      });
      return;
    }
    try {
      await createAccount.mutateAsync(formData);
      setIsCreateDialogOpen(false);
      resetForm();
    } catch (err) {
      const explained = explainPostingError(err);
      if (explained) {
        setRuleViolation(explained);
        recordRejection(explained, {
          source: "chart_of_accounts",
          origin: "database",
          entityType: "chart_of_accounts",
          fields: [
            { field: "account_code", label: "Account code", value: formData.account_code },
            { field: "account_name", label: "Account name", value: formData.account_name },
            { field: "account_type", label: "Account type", value: formData.account_type },
          ],
          values: { action: "create" },
        });
      }
      else toast.error((err as Error)?.message || t("coa.createFailed"));
    }
  };

  const handleUpdate = async () => {
    if (!editingAccount) return;
    setRuleViolation(null);

    const partnerViolation = checkPartnerFundingNotRevenue([
      {
        account_code: editingAccount.account_code,
        account_name: formData.account_name,
        account_type: editingAccount.account_type,
      },
    ]);
    if (partnerViolation) {
      setRuleViolation(partnerViolation);
      recordRejection(partnerViolation, {
        source: "chart_of_accounts",
        origin: "client",
        entityType: "chart_of_accounts",
        entityId: editingAccount.id,
        fields: [
          { field: "account_code", label: "Account code", value: editingAccount.account_code },
          { field: "account_name", label: "Account name", value: formData.account_name },
          { field: "account_type", label: "Account type", value: editingAccount.account_type },
        ],
        values: { action: "update" },
      });
      return;
    }

    try {
      await updateAccount.mutateAsync({
        id: editingAccount.id,
        account_name: formData.account_name,
        description: formData.description,
        is_active: editingAccount.is_active,
      });
      setEditingAccount(null);
      resetForm();
    } catch (err) {
      const explained = explainPostingError(err);
      if (explained) {
        setRuleViolation(explained);
        recordRejection(explained, {
          source: "chart_of_accounts",
          origin: "database",
          entityType: "chart_of_accounts",
          entityId: editingAccount.id,
          fields: [
            { field: "account_code", label: "Account code", value: editingAccount.account_code },
            { field: "account_name", label: "Account name", value: formData.account_name },
            { field: "account_type", label: "Account type", value: editingAccount.account_type },
          ],
          values: { action: "update" },
        });
      }
      else toast.error((err as Error)?.message || t("coa.updateFailed"));
    }
  };

  const handleEdit = (account: ChartOfAccount) => {
    setEditingAccount(account);
    setFormData({
      account_code: account.account_code,
      account_name: account.account_name,
      account_type: account.account_type,
      description: account.description || "",
      is_system_account: account.is_system_account,
    });
  };

  const handleDelete = async (accountId: string) => {
    await deleteAccount.mutateAsync(accountId);
  };

  const handleToggleActive = async (account: ChartOfAccount) => {
    await updateAccount.mutateAsync({
      id: account.id,
      is_active: !account.is_active,
    });
  };

  const getNextAccountCode = (type: AccountType): string => {
    const range = ACCOUNT_CODE_RANGES[type];
    const typeAccounts = accountsByType[type] || [];
    
    if (typeAccounts.length === 0) {
      return range.min;
    }
    
    const maxCode = Math.max(...typeAccounts.map(a => parseInt(a.account_code)));
    const nextCode = maxCode + 1;
    
    if (nextCode > parseInt(range.max)) {
      return ""; // Range exhausted
    }
    
    return nextCode.toString();
  };

  if (isLoading) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-72 mt-2" />
        </CardHeader>
        <CardContent className="space-y-4">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-32 w-full" />
        </CardContent>
      </Card>
    );
  }

  const accountTypes: AccountType[] = ['asset', 'liability', 'equity', 'revenue', 'cogs', 'expense'];

  return (
    <>
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <CircleDollarSign className="h-5 w-5" />
              {t("coa.title")}
            </CardTitle>
            <CardDescription>{t("coa.subtitle")}</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <ExportCoATemplateButton />
            <Dialog open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen}>
            <DialogTrigger asChild>
              <Button onClick={() => resetForm()}>
                <Plus className="h-4 w-4 me-2" />
                {t("coa.add")}
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("coa.createTitle")}</DialogTitle>
                <DialogDescription>{t("coa.createDescription")}</DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                {ruleViolation && <PostingRuleAlert violation={ruleViolation} onNavigate={() => setIsCreateDialogOpen(false)} />}
                <div className="space-y-2">
                  <Label>{t("coa.type")}</Label>
                  <Select
                    value={formData.account_type}
                    onValueChange={(value: AccountType) => {
                      setFormData(prev => ({
                        ...prev,
                        account_type: value,
                        account_code: getNextAccountCode(value),
                      }));
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {accountTypes.map(type => (
                        <SelectItem key={type} value={type}>
                          <div className="flex items-center gap-2">
                            {ACCOUNT_TYPE_ICONS[type]}
                            <span>{typeLabel(type)}</span>
                            <span className="text-muted-foreground text-xs" dir="ltr">
                              {t("coa.rangeShort", { min: ACCOUNT_CODE_RANGES[type].min, max: ACCOUNT_CODE_RANGES[type].max })}
                            </span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    {t("coa.range", { group: t(`coa.groups.${formData.account_type}`), min: ACCOUNT_CODE_RANGES[formData.account_type].min, max: ACCOUNT_CODE_RANGES[formData.account_type].max })}
                  </p>
                </div>
                
                <div className="space-y-2">
                  <Label>{t("coa.code")}</Label>
                  <Input
                    value={formData.account_code}
                    onChange={e => setFormData(prev => ({ ...prev, account_code: e.target.value }))}
                    placeholder={t("coa.codePlaceholder", { code: ACCOUNT_CODE_RANGES[formData.account_type].min })}
                    maxLength={4}
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>{t("coa.name")}</Label>
                  <Input
                    value={formData.account_name}
                    onChange={e => setFormData(prev => ({ ...prev, account_name: e.target.value }))}
                    placeholder={t("coa.namePlaceholder")}
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>{t("coa.descriptionOptional")}</Label>
                  <Textarea
                    value={formData.description}
                    onChange={e => setFormData(prev => ({ ...prev, description: e.target.value }))}
                    placeholder={t("coa.descriptionPlaceholder")}
                    rows={2}
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label>{t("coa.system")}</Label>
                    <p className="text-xs text-muted-foreground">{t("coa.systemHint")}</p>
                  </div>
                  <Switch
                    checked={formData.is_system_account}
                    onCheckedChange={checked => setFormData(prev => ({ ...prev, is_system_account: checked }))}
                  />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setIsCreateDialogOpen(false)}>
                  {t("coa.cancel")}
                </Button>
                <Button 
                  onClick={handleCreate}
                  disabled={!formData.account_code || !formData.account_name || createAccount.isPending}
                >
                  {createAccount.isPending ? t("coa.creating") : t("coa.create")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Search */}
        <div className="relative">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={t("coa.search")}
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="ps-10"
          />
        </div>

        {/* Accounts by Type */}
        <Accordion type="multiple" defaultValue={accountTypes} className="w-full">
          {accountTypes.map(type => {
            const typeAccounts = filteredByType[type] || [];
            const totalBalance = typeAccounts.reduce((sum, acc) => sum + (acc.balance || 0), 0);
            
            return (
              <AccordionItem key={type} value={type}>
                <AccordionTrigger className="hover:no-underline">
                  <div className="flex items-center justify-between w-full pe-4">
                    <div className="flex items-center gap-3">
                      <Badge className={ACCOUNT_TYPE_COLORS[type]}>
                        {ACCOUNT_TYPE_ICONS[type]}
                        <span className="ms-1">{typeLabel(type)}</span>
                      </Badge>
                      <span className="text-muted-foreground text-sm">
                        {t("coa.count", { count: typeAccounts.length })}
                      </span>
                    </div>
                    <span className="font-medium text-sm">
                      {formatCurrency(totalBalance)}
                    </span>
                  </div>
                </AccordionTrigger>
                <AccordionContent>
                  {typeAccounts.length === 0 ? (
                    <p className="text-muted-foreground text-sm py-4 text-center">
                      {t("coa.empty")}
                    </p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-24">{t("coa.col.code")}</TableHead>
                          <TableHead>{t("coa.col.name")}</TableHead>
                          <TableHead>{t("coa.col.description")}</TableHead>
                          <TableHead className="text-end">{t("coa.col.balance")}</TableHead>
                          <TableHead className="text-center">{t("coa.col.status")}</TableHead>
                          <TableHead className="text-end">{t("coa.col.actions")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {typeAccounts.map(account => (
                          <TableRow key={account.id} className={!account.is_active ? 'opacity-50' : ''}>
                            <TableCell className="font-mono font-medium">
                              {account.account_code}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                {account.account_name}
                                {account.is_system_account && (
                                  <Lock className="h-3 w-3 text-muted-foreground" />
                                )}
                              </div>
                            </TableCell>
                            <TableCell className="text-muted-foreground text-sm max-w-[200px] truncate">
                              {account.description || '-'}
                            </TableCell>
                            <TableCell className="text-end font-medium tabular-nums">
                              {formatCurrency(account.balance)}
                            </TableCell>
                            <TableCell className="text-center">
                              <Badge variant={account.is_active ? "default" : "secondary"}>
                                {account.is_active ? t("coa.active") : t("coa.inactive")}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => setVisibilityAccount(account)}
                                  title={t("coa.visibility")}
                                  aria-label={t("coa.visibility")}
                                >
                                  {(() => {
                                    const v = visibleBranchIdsFor(account.id);
                                    return v ? <EyeOff className="h-4 w-4 text-amber-600" /> : <Eye className="h-4 w-4" />;
                                  })()}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => setBranchSubAccountParent(account)}
                                  disabled={account.is_system_account}
                                  title={t("coa.subAccounts")}
                                  aria-label={t("coa.subAccounts")}
                                >
                                  <GitBranch className="h-4 w-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => handleEdit(account)}
                                  disabled={account.is_system_account}
                                  title={t("coa.edit")}
                                  aria-label={t("coa.edit")}
                                >
                                  <Pencil className="h-4 w-4" />
                                </Button>
                                <AlertDialog>
                                  <AlertDialogTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      disabled={account.has_transactions || account.is_system_account}
                                      title={t("coa.delete")}
                                      aria-label={t("coa.delete")}
                                    >
                                      <Trash2 className="h-4 w-4 text-destructive" />
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>{t("coa.deleteTitle")}</AlertDialogTitle>
                                      <AlertDialogDescription>{t("coa.deleteBody", { name: account.account_name })}</AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>{t("coa.cancel")}</AlertDialogCancel>
                                      <AlertDialogAction 
                                        onClick={() => handleDelete(account.id)}
                                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                      >
                                        {t("coa.deleteConfirm")}
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </AccordionContent>
              </AccordionItem>
            );
          })}
        </Accordion>

        {/* Edit Dialog */}
        <Dialog open={!!editingAccount} onOpenChange={(open) => !open && setEditingAccount(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("coa.editTitle")}</DialogTitle>
              <DialogDescription>{t("coa.editDescription")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {ruleViolation && <PostingRuleAlert violation={ruleViolation} onNavigate={() => setEditingAccount(null)} />}
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>{t("coa.code")}</Label>
                  <Input value={formData.account_code} disabled className="bg-muted" />
                </div>
                <div className="space-y-2">
                  <Label>{t("coa.type")}</Label>
                  <Input value={typeLabel(formData.account_type)} disabled className="bg-muted" />
                </div>
              </div>
              
              <div className="space-y-2">
                <Label>{t("coa.name")}</Label>
                <Input
                  value={formData.account_name}
                  onChange={e => setFormData(prev => ({ ...prev, account_name: e.target.value }))}
                />
              </div>
              
              <div className="space-y-2">
                <Label>{t("coa.description")}</Label>
                <Textarea
                  value={formData.description}
                  onChange={e => setFormData(prev => ({ ...prev, description: e.target.value }))}
                  rows={2}
                />
              </div>
              
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>{t("coa.active")}</Label>
                  <p className="text-xs text-muted-foreground">{t("coa.activeHint")}</p>
                </div>
                <Switch
                  checked={editingAccount?.is_active ?? true}
                  onCheckedChange={checked => setEditingAccount(prev => prev ? { ...prev, is_active: checked } : null)}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditingAccount(null)}>
                {t("coa.cancel")}
              </Button>
              <Button 
                onClick={handleUpdate}
                disabled={!formData.account_name || updateAccount.isPending}
              >
                {updateAccount.isPending ? t("coa.saving") : t("coa.save")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
    <CreateBranchSubAccountsDialog
      open={!!branchSubAccountParent}
      onOpenChange={(o) => { if (!o) setBranchSubAccountParent(null); }}
      parentAccount={branchSubAccountParent}
    />
    <AccountBranchVisibilityDialog
      open={!!visibilityAccount}
      onOpenChange={(o) => { if (!o) setVisibilityAccount(null); }}
      account={visibilityAccount}
    />
    </>
  );
}
