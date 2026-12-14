/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as http from "../http.js";
import type * as outcomes from "../outcomes.js";
import type * as paidRecipes from "../paidRecipes.js";
import type * as reactions from "../reactions.js";
import type * as recipeAccess from "../recipeAccess.js";
import type * as registry from "../registry.js";
import type * as sourceDiagnostics from "../sourceDiagnostics.js";
import type * as sourceRegistration from "../sourceRegistration.js";
import type * as usage from "../usage.js";
import type * as visitValidation from "../visitValidation.js";
import type * as visits from "../visits.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  http: typeof http;
  outcomes: typeof outcomes;
  paidRecipes: typeof paidRecipes;
  reactions: typeof reactions;
  recipeAccess: typeof recipeAccess;
  registry: typeof registry;
  sourceDiagnostics: typeof sourceDiagnostics;
  sourceRegistration: typeof sourceRegistration;
  usage: typeof usage;
  visitValidation: typeof visitValidation;
  visits: typeof visits;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
