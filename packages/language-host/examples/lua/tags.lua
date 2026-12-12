-- tags: a notrecode plugin written in Lua, run by the language host in a wasmoon VM (no io, os, package or debug).

local function list(schema)
  return { type = 'array', items = schema }
end

local tags = {
  type = 'object',
  properties = { tags = list({ type = 'string' }) },
  required = { 'tags' },
  additionalProperties = false,
}

return {
  protocol = 1,
  plugin = { id = 'lua-tags', version = '1.0.0' },
  operations = {
    {
      id = 'tags.normalize',
      kind = 'query',
      description = 'Lower-cases, trims, de-duplicates and sorts tags. Implemented in Lua.',
      input = tags,
      output = tags,
      expose = { title = 'Normalize tags', readOnly = true },
    },
    {
      id = 'tags.owner',
      kind = 'query',
      description = 'Tags a value with whoever demo.name names, through a kernel callback the grant must allow.',
      input = { type = 'object', properties = {} },
      output = { type = 'object', properties = { owner = { type = 'string' } }, required = { 'owner' }, additionalProperties = false },
      expose = { title = 'Tag owner', readOnly = true },
    },
  },
  contributions = {
    {
      name = 'normalize',
      operation = 'tags.normalize',
      phase = 'impl',
      run = function(payload)
        local seen, out = {}, {}
        for _, tag in ipairs(payload.tags) do
          local clean = string.lower(string.match(tag, '^%s*(.-)%s*$'))
          if clean ~= '' and not seen[clean] then
            seen[clean] = true
            out[#out + 1] = clean
          end
        end
        table.sort(out)
        return { tags = out }
      end,
    },
    {
      name = 'owner',
      operation = 'tags.owner',
      phase = 'impl',
      run = function(_, ctx)
        local name, err = notrecode.invoke(ctx, 'demo.name', {})
        if err ~= nil then return nil, err end
        return { owner = 'owner:' .. name }
      end,
    },
  },
}
