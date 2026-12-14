// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { createNobleCoreCrypto } from "./core.noble.js";
import type { CoreCryptoBackend } from "./types.js";

export const defaultCoreCrypto: CoreCryptoBackend = createNobleCoreCrypto();
