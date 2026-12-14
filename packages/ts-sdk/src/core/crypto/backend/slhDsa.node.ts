// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import * as nodeCrypto from "node:crypto";
import { createNodeSlhDsaBackend } from "./nodeSlhDsaImpl.js";
import { createNobleSlhDsaBackend } from "./slhDsa.noble.js";
import type { SlhDsaBackend } from "./types.js";

export const defaultSlhDsaBackend: SlhDsaBackend = createNodeSlhDsaBackend(nodeCrypto, createNobleSlhDsaBackend());
