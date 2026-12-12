import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { getApprovalCount } from "@/lib/api/approvals";

export const APPROVAL_COUNT_KEY = "approval-count";

/**
 * Journal entries and expenses waiting for approval, for owners and managers (the people who can
 * approve them). Others get no count and make no request.
 */
export function useApprovalCount() {
  const { restaurant, isOwner, isManager } = useAuth();
  const canApprove = isOwner || isManager;
  const query = useQuery({
    queryKey: [APPROVAL_COUNT_KEY, restaurant?.id],
    queryFn: () => getApprovalCount(restaurant!.id),
    enabled: !!restaurant?.id && canApprove,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  return { canApprove, count: canApprove ? query.data ?? null : null, refetch: query.refetch };
}
