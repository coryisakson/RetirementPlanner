import { ApiError } from "./api";

/** The app's query retry rule: the library's default of three tries, except a 404, which will not
 * change by asking again (a deleted plan is reported at once). */
export function retryUnlessNotFound(failures: number, error: unknown): boolean {
  return !(error instanceof ApiError && error.status === 404) && failures < 3;
}
