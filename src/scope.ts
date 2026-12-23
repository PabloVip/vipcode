// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { AsyncLocalStorage } from "node:async_hooks";

// En la terminal, un proceso de vipcode es una conversación. Dentro de un editor (vipcode acp) un solo proceso lleva varias
// a la vez, y lo que es de una (sus comandos en segundo plano, su historial de /undo) no lo puede ver ni parar otra. Lo que
// se ejecuta dentro de inScope lleva apuntado de qué conversación es; fuera de ahí todo funciona como siempre
const storage = new AsyncLocalStorage<object>();

export function inScope<T>(scope: object, run: () => T): T {
  return storage.run(scope, run);
}

export function currentScope(): object | undefined {
  return storage.getStore();
}

// ¿Lo que lanzó «owner» es de la conversación en la que estamos? Sin conversaciones separadas, todo lo es
export function inMyScope(owner: object | undefined): boolean {
  const scope = storage.getStore();
  return scope === undefined || scope === owner;
}

// Un dato de todo el proceso que pasa a ser uno por conversación
export function perScope<T>(create: () => T): () => T {
  const shared = create();
  const own = new WeakMap<object, T>();
  return () => {
    const scope = storage.getStore();
    if (!scope) {
      return shared;
    }
    let value = own.get(scope);
    if (value === undefined) {
      value = create();
      own.set(scope, value);
    }
    return value;
  };
}
