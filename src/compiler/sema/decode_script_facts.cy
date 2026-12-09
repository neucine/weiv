// Operation: backend JSON -> owned script facts and separate code; validates fields.
import { DecodedScript } from .compiler.sema.decoded_script;
import { Value } from std.json;
import std.json;
import { ScriptDecodeError } from .compiler.sema.script_json;
import .compiler.sema.script_json as validation;
import { ScriptFacts, PropsFacts, StateFacts, ScriptImport, ScriptBinding, ScriptDiagnostic, HelperFacts, MutationFacts, AliasFacts, CallbackRegistrationFacts } from .compiler.sema.script_facts;

fn decode_text(value: &const Value): string ! ScriptDecodeError {
    return validation.text(value)!;
}

fn decode_import(value: &const Value): ScriptImport ! ScriptDecodeError {
    return switch value {
        .object(object) => ScriptImport {
            source: validation.text_field(&object, "source")!,
            kind: validation.text_field(&object, "kind")!,
            imported_name: validation.optional_text_field(&object, "imported_name")!,
            local_name: validation.text_field(&object, "local_name")!,
            span: validation.span(&object, "span_start", "span_end")!,
        };
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    };
}

fn decode_binding(value: &const Value): ScriptBinding ! ScriptDecodeError {
    return switch value {
        .object(object) => ScriptBinding {
            name: validation.text_field(&object, "name")!,
            kind: validation.text_field(&object, "kind")!,
            exported: validation.bool_field(&object, "exported")!,
            template_visible: validation.bool_field(&object, "template_visible")!,
            callable: validation.bool_field(&object, "callable")!,
            type_annotation: validation.optional_text_field(&object, "type_annotation")!,
            span: validation.span(&object, "span_start", "span_end")!,
        };
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    };
}

fn decode_diagnostic(value: &const Value): ScriptDiagnostic ! ScriptDecodeError {
    return switch value {
        .object(object) => ScriptDiagnostic {
            severity: validation.text_field(&object, "severity")!,
            message: validation.text_field(&object, "message")!,
            span: validation.span(&object, "span_start", "span_end")!,
            line: (validation.unsigned(validation.required(&object, "line")!, 4294967295)!) as u32,
            column: (validation.unsigned(validation.required(&object, "column")!, 4294967295)!) as u32,
            code: validation.optional_text_field(&object, "code")!,
        };
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    };
}

fn decode_helper(value: &const Value): HelperFacts ! ScriptDecodeError {
    return switch value {
        .object(object) => HelperFacts {
            name: validation.text_field(&object, "name")!,
            kind: validation.text_field(&object, "kind")!,
            span: validation.span(&object, "span_start", "span_end")!,
            reads: validation.record_field<string>(&object, "reads", decode_text)!,
            writes: validation.record_field<string>(&object, "writes", decode_text)!,
            calls: validation.record_field<string>(&object, "calls", decode_text)!,
            async_flag: validation.bool_field(&object, "async_flag")!,
            returns_expression_only: validation.bool_field(&object, "returns_expression_only")!,
            contains_external_reads: validation.bool_field(&object, "contains_external_reads")!,
            contains_side_effects: validation.bool_field(&object, "contains_side_effects")!,
        };
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    };
}

fn decode_mutation(value: &const Value): MutationFacts ! ScriptDecodeError {
    return switch value {
        .object(object) => MutationFacts {
            binding: validation.text_field(&object, "binding")!,
            kind: validation.text_field(&object, "kind")!,
            span: validation.span(&object, "span_start", "span_end")!,
            statement_position: validation.bool_field(&object, "statement_position")!,
            member_path: validation.optional_text_field(&object, "member_path")!,
            inside_callback: validation.bool_field(&object, "inside_callback")!,
            callback_owned_candidate: validation.bool_field(&object, "callback_owned_candidate")!,
        };
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    };
}

fn decode_alias(value: &const Value): AliasFacts ! ScriptDecodeError {
    return switch value {
        .object(object) => AliasFacts {
            alias: validation.text_field(&object, "alias")!,
            target: validation.text_field(&object, "target")!,
            kind: validation.text_field(&object, "kind")!,
            span: validation.span(&object, "span_start", "span_end")!,
        };
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    };
}

fn decode_callback(value: &const Value): CallbackRegistrationFacts ! ScriptDecodeError {
    return switch value {
        .object(object) => CallbackRegistrationFacts {
            callee: validation.text_field(&object, "callee")!,
            callback_kind: validation.text_field(&object, "callback_kind")!,
            span: validation.span(&object, "callback_span_start", "callback_span_end")!,
            owned_candidate: validation.bool_field(&object, "owned_candidate")!,
            reason: validation.text_field(&object, "reason")!,
        };
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    };
}

fn decode_props(value: &const Value): ?PropsFacts ! ScriptDecodeError {
    switch value {
        .null => {
            const empty: ?PropsFacts = none;
            return empty;
        }
        .object(object) => {
            const props: PropsFacts = {
                has_props_export: validation.bool_field(&object, "has_props_export")!,
                props_binding_name: validation.optional_text_field(&object, "props_binding_name")!,
                props_type_name: validation.optional_text_field(&object, "props_type_name")!
            };
            const present: ?PropsFacts = props;
            return present;
        }
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    }
}

fn empty_state(): StateFacts {
    return {
        helpers: list<HelperFacts>(),
        mutations: list<MutationFacts>(),
        aliases: list<AliasFacts>(),
        callback_registrations: list<CallbackRegistrationFacts>()
    };
}

fn decode_state(value: &const Value): StateFacts ! ScriptDecodeError {
    return switch value {
        .null => empty_state();
        .object(object) => StateFacts {
            helpers: validation.default_records<HelperFacts>(&object, "helpers", decode_helper)!,
            mutations: validation.default_records<MutationFacts>(&object, "mutations", decode_mutation)!,
            aliases: validation.default_records<AliasFacts>(&object, "aliases", decode_alias)!,
            callback_registrations: validation.default_records<CallbackRegistrationFacts>(&object, "callback_registrations", decode_callback)!
        };
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    };
}

pub fn decode(source: string): DecodedScript ! ScriptDecodeError {
    const root = json.parse(source) catch (code) {
        throw ScriptDecodeError.invalid_json;
    };
    switch root {
        .object(object) => {
            const facts: ScriptFacts = {
                ok: validation.bool_field(&object, "ok")!,
                source_path: validation.text_field(&object, "source_path")!,
                props: decode_props(validation.required(&object, "props")!)!,
                imports: validation.record_field<ScriptImport>(&object, "imports", decode_import)!,
                bindings: validation.record_field<ScriptBinding>(&object, "bindings", decode_binding)!,
                state_facts: decode_state(validation.required(&object, "state_analysis")!)!,
                diagnostics: validation.record_field<ScriptDiagnostic>(&object, "diagnostics", decode_diagnostic)!
            };
            return {
                facts: facts,
                transpiled_code: validation.text_field(&object, "transpiled_code")!
            };
        }
        _ => {
            throw ScriptDecodeError.wrong_type;
        }
    }
}
