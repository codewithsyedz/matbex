/** The businesses the signed-in user belongs to, and switching the active one (server/src/modules/account). */
import { apiRequest } from "./http";

export interface Business {
  tenantId: string;
  name: string;
  roles: string[];
  status: string;
  restaurants: number;
  active: boolean;
}

export async function listBusinesses() {
  const { data } = await apiRequest<{ businesses: Business[] }>("/account/businesses");
  return data.businesses;
}

export async function setActiveBusiness(tenantId: string) {
  const { data } = await apiRequest<{ tenantId: string; restaurantId: string | null }>("/account/active-business", { body: { tenantId } });
  return data;
}
