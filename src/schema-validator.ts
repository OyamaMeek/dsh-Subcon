/**
 * 轻量零依赖 JSON Schema 校验器，用于验证结构化输出满足调用方声明的 schema 契约。
 */
export interface SchemaValidationResult {
  readonly valid: boolean
  readonly errors: readonly string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'object':
      return isPlainObject(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      return true
  }
}

function validateNode(
  value: unknown,
  schema: Readonly<Record<string, unknown>>,
  pathLabel: string,
  errors: string[],
): void {
  if (errors.length >= 20) return

  if (schema.const !== undefined && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    errors.push(`${pathLabel}: 必须等于常量 ${JSON.stringify(schema.const)}`)
    return
  }

  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))
    if (!matched) {
      errors.push(`${pathLabel}: 值不在允许枚举范围内 (${schema.enum.map((e) => JSON.stringify(e)).join(', ')})`)
      return
    }
  }

  if (typeof schema.type === 'string') {
    if (!matchesType(value, schema.type)) {
      errors.push(`${pathLabel}: 期望类型 ${schema.type}`)
      return
    }
  } else if (Array.isArray(schema.type)) {
    const allowedTypes = schema.type.filter((t): t is string => typeof t === 'string')
    if (allowedTypes.length > 0 && !allowedTypes.some((t) => matchesType(value, t))) {
      errors.push(`${pathLabel}: 期望类型为 ${allowedTypes.join(' | ')}`)
      return
    }
  }

  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === 'string' && !Object.prototype.hasOwnProperty.call(value, reqKey)) {
          errors.push(`${pathLabel}: 缺少必填字段 "${reqKey}"`)
        }
      }
    }

    const props = isPlainObject(schema.properties) ? schema.properties : undefined
    if (props) {
      for (const [propKey, propSchema] of Object.entries(props)) {
        if (Object.prototype.hasOwnProperty.call(value, propKey) && isPlainObject(propSchema)) {
          validateNode(value[propKey], propSchema, `${pathLabel}.${propKey}`, errors)
        }
      }
    }

    if (schema.additionalProperties === false && props) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          errors.push(`${pathLabel}: 不允许出现未声明字段 "${key}"`)
        }
      }
    } else if (isPlainObject(schema.additionalProperties)) {
      for (const [key, val] of Object.entries(value)) {
        if (!props || !Object.prototype.hasOwnProperty.call(props, key)) {
          validateNode(val, schema.additionalProperties, `${pathLabel}.${key}`, errors)
        }
      }
    }
  }

  if (Array.isArray(value) && isPlainObject(schema.items)) {
    for (let i = 0; i < value.length; i += 1) {
      validateNode(value[i], schema.items, `${pathLabel}[${i}]`, errors)
      if (errors.length >= 20) break
    }
  }
}

export function validateAgainstJsonSchema(
  value: unknown,
  schema: Readonly<Record<string, unknown>>,
): SchemaValidationResult {
  const errors: string[] = []
  validateNode(value, schema, '$', errors)
  return {
    valid: errors.length === 0,
    errors,
  }
}
