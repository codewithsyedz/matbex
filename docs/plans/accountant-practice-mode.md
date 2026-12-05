# Accountant practice mode

Wafeq comparison item 5 (`docs/research/matbex-vs-wafeq.md`): one accountant login for many client businesses.

## How it works (phase 1, built 6 December 2026)
- **Membership already existed.** Accepting an invite from another business adds a `user_tenant_roles` row (and a `user_roles` row for the restaurant) without removing the old ones, so an accountant can belong to many businesses. Policies keyed on `user_belongs_to_tenant` already allow each of them.
- **The active business** is `profiles.tenant_id` (+ `restaurant_id`). Many policies and screens read it, so switching changes only those two columns.
- **API:** `GET /api/v1/account/businesses` lists the user's businesses and marks the active one. `POST /api/v1/account/active-business { tenantId }` switches, only to a business where the user has a non-superadmin role, and writes `ACTIVE_BUSINESS_SWITCHED` to `audit_logs` (`server/src/modules/account`). Browsers still cannot change their profile's business directly (`prevent_profile_tenant_self_assignment`).
- **Switcher:** the header shows a Business switcher when the user belongs to more than one business (`BusinessSwitcher.tsx`). After switching, the persisted query cache and the auth snapshot are cleared and the page reloads, so nothing of the previous business stays on screen.
- **Roles follow the active business.** The app used to combine a user's roles from every business, so an owner of their own firm would get owner screens in a client's business. Only the active business's roles (and SuperAdmin) apply now (`AuthCore.tsx`). The database always enforced the real role.

## Next (phase 2)
- **Firm dashboard:** one screen with each client's pending work, from the Accountant Dashboard's queries per business. Unposted days, expenses waiting for approval, bank lines to match, close checklist.
- **Firm invites:** an owner invites an accounting firm (a group of accountants) instead of one person; firm-level seats in billing.
- **Tenant isolation test:** add an attacker who belongs to two businesses and check they cannot reach a third.
