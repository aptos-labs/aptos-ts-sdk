// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { createNobleSlhDsaBackend } from "./slhDsa.noble.js";
import type { SlhDsaBackend } from "./types.js";

export const defaultSlhDsaBackend: SlhDsaBackend = createNobleSlhDsaBackend();
