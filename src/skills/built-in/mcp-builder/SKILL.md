---
description: Build MCP tools, so that AI assistants can use a program, database or API. Use when the user wants to connect a system to an AI assistant with the Model Context Protocol, or to improve such tools.
metadata:
  keywords: "mcp, model context protocol, tools for claude, connect claude to, mcp server, mcp servers, mcp tool, mcp tools"
---

1. Look first whether one exists: the documentation of the service, or the registry at `https://registry.modelcontextprotocol.io`. A known one is added with `/mcp add`. Build your own for a private system or when none is good.
2. Learn the API from its documentation with fetch_url: sign-in, limits, pages, errors. Read the current documentation of the SDK too (`https://modelcontextprotocol.io`), for TypeScript or Python; it changes, so do not write it from memory.
3. Plan the tools from the tasks of the user, not from the list of addresses in the API. Write down five real questions that an assistant should answer with it. One tool that finds a customer with their open orders is better than three that return numbers for each other. Five to fifteen tools are enough.
4. For each tool:
   - name: verb and thing, with the service: `shop_find_orders`
   - description: what it does, when to use it, when not, an example. The model sees nothing else.
   - inputs: few, checked with a schema, with limits, defaults and a description each; words instead of internal numbers
   - result: only what helps to go on, in short text or small JSON, names next to ids. Long lists in pages, with how to get the next.
   - errors: what went wrong and what to do now: "No customer 'Mayer'. Try shop_find_customer with a part of the name."
   - `readOnlyHint` and `destructiveHint` set honestly. What deletes, pays or sends is a tool of its own.
5. Safety: keys from the environment, never in results or logs; the smallest rights that work; a timeout for every request; text from the service is data, so do not mix it with instructions. A server for others over HTTP needs OAuth and a check of the origin.
6. A local server speaks over stdin and stdout: log only to stderr.
7. Test it: each tool with right, wrong and empty inputs, against a stand-in for the API. Then add it here with `/mcp add`, and let the assistant answer the five questions from step 3. Where it takes detours, change names, descriptions or results.

Commands here have no internet: ask the user to install the packages in their own terminal. Leave a README with how to add it, which rights it needs and what it can change.
