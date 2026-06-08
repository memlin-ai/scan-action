"use strict";
exports.id = 310;
exports.ids = [310];
exports.modules = {

/***/ 310:
/***/ ((__unused_webpack___webpack_module__, __webpack_exports__, __webpack_require__) => {

/* harmony export */ __webpack_require__.d(__webpack_exports__, {
/* harmony export */   writeDbObjectSchemaDocs: () => (/* binding */ writeDbObjectSchemaDocs)
/* harmony export */ });
// Schema-doc writer: for each DB-object node the SQL scanner found
// (db_table, db_view, db_procedure, db_function), upsert a kind='schema'
// document so it surfaces on the Schemas page where agents reference it as
// a constraint. The code graph already stores the object as a node — this
// closes the gap to the document layer where agents actually look.
//
// Idempotency: keyed by `metadata.imported_from = 'graph:<kind>:<name>'`,
// scoped to the project. If a doc with that key already exists for the
// project we update its source-file pointer (a table may move .sql files
// between scans) but leave the body alone in case a user has refined it.
//
// Why not write these from sql-schema.ts directly? The DB-object nodes are
// the union of two sources: (a) sql-schema.ts CREATE-statement detection,
// (b) reads_table/writes_table edges from C# Dapper/EF Core. Both produce
// db_table nodes that merge by name. We want one schema doc per object,
// not one per source — so we run after persistGraph, walk the persisted
// nodes, and emit docs.
// The DB-object kinds we mirror to the Schemas page. App-language
// 'function' nodes are NOT included — those are not DB objects.
const DB_OBJECT_KINDS = ['db_table', 'db_view', 'db_procedure', 'db_function'];
const HUMAN_LABEL = {
    db_table: 'Table',
    db_view: 'View',
    db_procedure: 'Procedure',
    db_function: 'Function',
};
const DEFINES_EDGE = {
    db_table: 'defines_table',
    db_view: 'defines_view',
    db_procedure: 'defines_procedure',
    db_function: 'defines_function',
};
function importedFromKey(kind, name) {
    return `graph:${kind}:${name}`;
}
/**
 * Build the body of a schema doc. Intentionally minimal — names, the kind,
 * the .sql files it was defined in. We do NOT include the CREATE statement
 * verbatim (the trust contract for the polyglot graph: structure stays,
 * source bytes don't).
 */
function buildBody(args) {
    const lines = [];
    lines.push(`# ${HUMAN_LABEL[args.kind]}: ${args.name}`);
    lines.push('');
    if (args.definedIn.length > 0) {
        lines.push(`Defined in:`);
        for (const f of args.definedIn)
            lines.push(`- \`${f}\``);
    }
    else {
        lines.push(`Inferred from code references (Dapper / EF Core). No .sql definition file located in this scan.`);
    }
    lines.push('');
    lines.push(`_This schema entry mirrors a \`${args.kind}\` node in the code graph. Agents read it as a constraint when generating code that touches \`${args.name}\`._`);
    return lines.join('\n');
}
async function writeDbObjectSchemaDocs(admin, args, nodes, edges) {
    const result = {
        written: 0,
        skipped: 0,
        by_kind: { db_table: 0, db_view: 0, db_procedure: 0, db_function: 0 },
    };
    // Group nodes by kind + name; collect the .sql files that define each
    // via the `defines_*` edges. A node may appear multiple times in the
    // spec list (sql-schema.ts pushes the moduleNode + objectNode per
    // occurrence) — Map dedup handles that naturally.
    const objectsByKindName = new Map();
    for (const n of nodes) {
        if (!isDbObjectKind(n.kind))
            continue;
        const key = `${n.kind}::${n.identifier}`;
        if (!objectsByKindName.has(key)) {
            objectsByKindName.set(key, { kind: n.kind, name: n.identifier, definedIn: new Set() });
        }
    }
    for (const e of edges) {
        if (!isDbObjectKind(e.dst.kind))
            continue;
        const wantEdge = DEFINES_EDGE[e.dst.kind];
        if (e.edgeKind !== wantEdge)
            continue;
        const key = `${e.dst.kind}::${e.dst.identifier}`;
        const entry = objectsByKindName.get(key);
        if (!entry)
            continue;
        // The src of a defines_* edge is the .sql module node — its filePath
        // is the repo-relative path of the schema file.
        if (e.src.filePath)
            entry.definedIn.add(e.src.filePath);
    }
    if (objectsByKindName.size === 0)
        return result;
    // Look up which (kind, name) pairs ALREADY have a schema doc in this
    // project so we can skip them. One query, project-scoped.
    const importedFromKeys = [...objectsByKindName.values()].map((o) => importedFromKey(o.kind, o.name));
    const existing = new Set();
    // Supabase's `in()` accepts up to ~1000 values comfortably; chunk to be safe.
    const CHUNK = 500;
    for (let i = 0; i < importedFromKeys.length; i += CHUNK) {
        const slice = importedFromKeys.slice(i, i + CHUNK);
        const { data } = await admin
            .from('documents')
            .select('metadata')
            .eq('account_id', args.accountId)
            .eq('project_id', args.projectId)
            .eq('kind', 'schema')
            .in('metadata->>imported_from', slice);
        for (const row of (data ?? [])) {
            const k = row.metadata?.imported_from;
            if (typeof k === 'string')
                existing.add(k);
        }
    }
    for (const obj of objectsByKindName.values()) {
        const key = importedFromKey(obj.kind, obj.name);
        if (existing.has(key)) {
            result.skipped++;
            continue;
        }
        const definedIn = [...obj.definedIn].sort();
        const { error } = await admin.rpc('write_document', {
            p_document_id: null,
            p_account_id: args.accountId,
            p_project_id: args.projectId,
            p_scope: 'project',
            p_kind: 'schema',
            p_title: `${HUMAN_LABEL[obj.kind]}: ${obj.name}`,
            p_path: definedIn[0] ?? null,
            p_content: buildBody({ kind: obj.kind, name: obj.name, definedIn }),
            p_embedding: null,
            p_metadata: {
                status: 'active',
                scribe_source: 'repo:scan',
                scribe_repo: args.repoSlug,
                kind_detail: obj.kind,
                db_object_kind: obj.kind.replace(/^db_/, ''),
                db_object_name: obj.name,
                defined_in: definedIn,
                imported_from: key,
                imported_by_scanner: 'discovery',
            },
            p_commit_message: 'discovery scan: indexed db object',
            p_yjs_state_b64: null,
        });
        if (error) {
            // Don't throw — keep going. A single doc failure shouldn't break the scan.
            console.warn(`[schema-docs] failed to write ${key}: ${error.message}`);
            continue;
        }
        result.written++;
        result.by_kind[obj.kind]++;
    }
    return result;
}
function isDbObjectKind(k) {
    return DB_OBJECT_KINDS.includes(k);
}
//# sourceMappingURL=schema-docs.js.map

/***/ })

};
;