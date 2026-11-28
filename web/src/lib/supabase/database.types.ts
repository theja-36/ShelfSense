
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "ai_drafts": {
                  Row: {
                    "accepted_at": string | null,"accepted_by": string | null,"content": NonNullable<Json>,"created_at": string,"facts_hash": string,"flags": NonNullable<Json>,"in_exports": boolean,"model": string,"provider": string,"request_id": string,"supplier_product_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"content": NonNullable<Json>,"created_at"?: string,"facts_hash": string,"flags": NonNullable<Json>,"in_exports"?: boolean,"model": string,"provider": string,"request_id": string,"supplier_product_id": string,"workspace_id": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"content"?: NonNullable<Json>,"created_at"?: string,"facts_hash"?: string,"flags"?: NonNullable<Json>,"in_exports"?: boolean,"model"?: string,"provider"?: string,"request_id"?: string,"supplier_product_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ai_drafts_product_fkey"
      columns: ["workspace_id","provider","supplier_product_id"]
isOneToOne: false
      referencedRelation: "catalog_products"
      referencedColumns: ["workspace_id","provider","supplier_product_id"]
    }
                  ]
                },"ai_requests": {
                  Row: {
                    "charged_micro": number,"connection_id": string,"created_at": string,"facts_hash": string | null,"finished_at": string | null,"id": string,"input_tokens": number | null,"job_id": string | null,"model": string | null,"outcome": string | null,"output_tokens": number | null,"provider": string,"requested_by": string | null,"reserved_micro": number,"sent_at": string | null,"status": string,"supplier_product_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "charged_micro"?: number,"connection_id": string,"created_at"?: string,"facts_hash"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number | null,"job_id"?: string | null,"model"?: string | null,"outcome"?: string | null,"output_tokens"?: number | null,"provider": string,"requested_by"?: string | null,"reserved_micro": number,"sent_at"?: string | null,"status"?: string,"supplier_product_id": string,"workspace_id": string
                  }
                  Update: {
                    "charged_micro"?: number,"connection_id"?: string,"created_at"?: string,"facts_hash"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number | null,"job_id"?: string | null,"model"?: string | null,"outcome"?: string | null,"output_tokens"?: number | null,"provider"?: string,"requested_by"?: string | null,"reserved_micro"?: number,"sent_at"?: string | null,"status"?: string,"supplier_product_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ai_requests_provider_fkey"
      columns: ["provider"]
isOneToOne: false
      referencedRelation: "providers"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "ai_requests_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"ai_settings": {
                  Row: {
                    "monthly_limit_cents": number,"updated_at": string,"updated_by": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "monthly_limit_cents": number,"updated_at"?: string,"updated_by"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "monthly_limit_cents"?: number,"updated_at"?: string,"updated_by"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ai_settings_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: true
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"audit_log": {
                  Row: {
                    "action": string,"actor": string | null,"at": string,"id": number,"meta": Json | null,"target": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor"?: string | null,"at"?: string,"id"?: number,"meta"?: Json | null,"target"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "action"?: string,"actor"?: string | null,"at"?: string,"id"?: number,"meta"?: Json | null,"target"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_log_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"budget_ledger": {
                  Row: {
                    "created_at": string,"delta": number,"id": number,"job_id": string | null,"kind": string,"meta": NonNullable<Json>,"period_key": string,"pool": string,"reservation_id": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"delta": number,"id"?: number,"job_id"?: string | null,"kind": string,"meta"?: NonNullable<Json>,"period_key": string,"pool": string,"reservation_id"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"delta"?: number,"id"?: number,"job_id"?: string | null,"kind"?: string,"meta"?: NonNullable<Json>,"period_key"?: string,"pool"?: string,"reservation_id"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "budget_ledger_pool_fkey"
      columns: ["pool"]
isOneToOne: false
      referencedRelation: "providers"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "budget_ledger_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"budget_overrides": {
                  Row: {
                    "created_at": string,"expires_at": string,"pct": number,"pool": string,"reason": string,"set_by": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"expires_at": string,"pct": number,"pool": string,"reason": string,"set_by"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"expires_at"?: string,"pct"?: number,"pool"?: string,"reason"?: string,"set_by"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "budget_overrides_pool_fkey"
      columns: ["pool"]
isOneToOne: false
      referencedRelation: "providers"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "budget_overrides_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"budget_reservations": {
                  Row: {
                    "amount": number,"closed_at": string | null,"created_at": string,"expires_at": string,"id": string,"job_id": string | null,"period_key": string,"pool": string,"ref": string | null,"settled_amount": number | null,"status": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"closed_at"?: string | null,"created_at"?: string,"expires_at": string,"id"?: string,"job_id"?: string | null,"period_key": string,"pool": string,"ref"?: string | null,"settled_amount"?: number | null,"status"?: string,"workspace_id": string
                  }
                  Update: {
                    "amount"?: number,"closed_at"?: string | null,"created_at"?: string,"expires_at"?: string,"id"?: string,"job_id"?: string | null,"period_key"?: string,"pool"?: string,"ref"?: string | null,"settled_amount"?: number | null,"status"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "budget_reservations_job_id_fkey"
      columns: ["job_id"]
isOneToOne: false
      referencedRelation: "sync_jobs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "budget_reservations_pool_fkey"
      columns: ["pool"]
isOneToOne: false
      referencedRelation: "providers"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "budget_reservations_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "budget_reservations_workspace_id_pool_period_key_fkey"
      columns: ["workspace_id","pool","period_key"]
isOneToOne: false
      referencedRelation: "budget_usage"
      referencedColumns: ["workspace_id","pool","period_key"]
    }
                  ]
                },"budget_usage": {
                  Row: {
                    "limit_snapshot": number,"period_key": string,"pool": string,"reserved": number,"updated_at": string,"used": number,"warned_at": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "limit_snapshot": number,"period_key": string,"pool": string,"reserved"?: number,"updated_at"?: string,"used"?: number,"warned_at"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "limit_snapshot"?: number,"period_key"?: string,"pool"?: string,"reserved"?: number,"updated_at"?: string,"used"?: number,"warned_at"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "budget_usage_pool_fkey"
      columns: ["pool"]
isOneToOne: false
      referencedRelation: "providers"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "budget_usage_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"catalog_inventory": {
                  Row: {
                    "country_code": string,"factory_inventory": number | null,"fetched_at": string,"provider": string,"supplier_inventory": number | null,"supplier_variant_id": string,"total_inventory": number | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "country_code": string,"factory_inventory"?: number | null,"fetched_at"?: string,"provider": string,"supplier_inventory"?: number | null,"supplier_variant_id": string,"total_inventory"?: number | null,"workspace_id": string
                  }
                  Update: {
                    "country_code"?: string,"factory_inventory"?: number | null,"fetched_at"?: string,"provider"?: string,"supplier_inventory"?: number | null,"supplier_variant_id"?: string,"total_inventory"?: number | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "catalog_inventory_variant_fkey"
      columns: ["workspace_id","provider","supplier_variant_id"]
isOneToOne: false
      referencedRelation: "catalog_variants"
      referencedColumns: ["workspace_id","provider","supplier_variant_id"]
    }
                  ]
                },"catalog_products": {
                  Row: {
                    "archived_at": string | null,"availability": string,"category_id": string | null,"category_path": string | null,"connection_id": string,"created_at": string,"currency": string,"delivery_cycle": string | null,"delivery_max": number | null,"delivery_min": number | null,"description_text": string | null,"detail_hash": string | null,"detail_level": string,"discount_rate": number | null,"first_seen_job": string | null,"hydrated_at": string | null,"hydrated_job": string | null,"id": string,"image_urls": (string)[] | null,"is_video": boolean | null,"last_seen_job": string | null,"list_synced_at": string,"listed_count": number | null,"main_image": string | null,"now_price": number | null,"package_weight_g": number | null,"provider": string,"raw_hash": string,"sell_price_max": number | null,"sell_price_min": number | null,"sku": string | null,"spu": string | null,"supplier_name": string | null,"supplier_product_id": string,"supplier_status": string | null,"title": string,"updated_at": string,"weight_g": number | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"availability"?: string,"category_id"?: string | null,"category_path"?: string | null,"connection_id": string,"created_at"?: string,"currency"?: string,"delivery_cycle"?: string | null,"delivery_max"?: number | null,"delivery_min"?: number | null,"description_text"?: string | null,"detail_hash"?: string | null,"detail_level"?: string,"discount_rate"?: number | null,"first_seen_job"?: string | null,"hydrated_at"?: string | null,"hydrated_job"?: string | null,"id"?: string,"image_urls"?: (string)[] | null,"is_video"?: boolean | null,"last_seen_job"?: string | null,"list_synced_at"?: string,"listed_count"?: number | null,"main_image"?: string | null,"now_price"?: number | null,"package_weight_g"?: number | null,"provider": string,"raw_hash": string,"sell_price_max"?: number | null,"sell_price_min"?: number | null,"sku"?: string | null,"spu"?: string | null,"supplier_name"?: string | null,"supplier_product_id": string,"supplier_status"?: string | null,"title": string,"updated_at"?: string,"weight_g"?: number | null,"workspace_id": string
                  }
                  Update: {
                    "archived_at"?: string | null,"availability"?: string,"category_id"?: string | null,"category_path"?: string | null,"connection_id"?: string,"created_at"?: string,"currency"?: string,"delivery_cycle"?: string | null,"delivery_max"?: number | null,"delivery_min"?: number | null,"description_text"?: string | null,"detail_hash"?: string | null,"detail_level"?: string,"discount_rate"?: number | null,"first_seen_job"?: string | null,"hydrated_at"?: string | null,"hydrated_job"?: string | null,"id"?: string,"image_urls"?: (string)[] | null,"is_video"?: boolean | null,"last_seen_job"?: string | null,"list_synced_at"?: string,"listed_count"?: number | null,"main_image"?: string | null,"now_price"?: number | null,"package_weight_g"?: number | null,"provider"?: string,"raw_hash"?: string,"sell_price_max"?: number | null,"sell_price_min"?: number | null,"sku"?: string | null,"spu"?: string | null,"supplier_name"?: string | null,"supplier_product_id"?: string,"supplier_status"?: string | null,"title"?: string,"updated_at"?: string,"weight_g"?: number | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "catalog_products_connection_fkey"
      columns: ["connection_id","workspace_id","provider"]
isOneToOne: false
      referencedRelation: "connections"
      referencedColumns: ["id","workspace_id","provider"]
    }
                  ]
                },"catalog_selections": {
                  Row: {
                    "created_at": string,"provider": string,"selected_by": string | null,"supplier_product_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"provider": string,"selected_by"?: string | null,"supplier_product_id": string,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"provider"?: string,"selected_by"?: string | null,"supplier_product_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "catalog_selections_product_fkey"
      columns: ["workspace_id","provider","supplier_product_id"]
isOneToOne: false
      referencedRelation: "catalog_products"
      referencedColumns: ["workspace_id","provider","supplier_product_id"]
    }
                  ]
                },"catalog_tracked": {
                  Row: {
                    "active": boolean,"created_at": string,"provider": string,"refresh_attempted_at": string | null,"subscribe_attempted_at": string | null,"subscribed": boolean,"subscribed_at": string | null,"supplier_product_id": string,"tracked_by": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"created_at"?: string,"provider": string,"refresh_attempted_at"?: string | null,"subscribe_attempted_at"?: string | null,"subscribed"?: boolean,"subscribed_at"?: string | null,"supplier_product_id": string,"tracked_by"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "active"?: boolean,"created_at"?: string,"provider"?: string,"refresh_attempted_at"?: string | null,"subscribe_attempted_at"?: string | null,"subscribed"?: boolean,"subscribed_at"?: string | null,"supplier_product_id"?: string,"tracked_by"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "catalog_tracked_product_fkey"
      columns: ["workspace_id","provider","supplier_product_id"]
isOneToOne: false
      referencedRelation: "catalog_products"
      referencedColumns: ["workspace_id","provider","supplier_product_id"]
    }
                  ]
                },"catalog_variants": {
                  Row: {
                    "fetched_at": string,"height_mm": number | null,"id": string,"length_mm": number | null,"provider": string,"sell_price": number | null,"sku": string | null,"stock_checked_at": string | null,"stock_source": string | null,"supplier_product_id": string,"supplier_variant_id": string,"variant_key": string | null,"weight_g": number | null,"width_mm": number | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "fetched_at"?: string,"height_mm"?: number | null,"id"?: string,"length_mm"?: number | null,"provider": string,"sell_price"?: number | null,"sku"?: string | null,"stock_checked_at"?: string | null,"stock_source"?: string | null,"supplier_product_id": string,"supplier_variant_id": string,"variant_key"?: string | null,"weight_g"?: number | null,"width_mm"?: number | null,"workspace_id": string
                  }
                  Update: {
                    "fetched_at"?: string,"height_mm"?: number | null,"id"?: string,"length_mm"?: number | null,"provider"?: string,"sell_price"?: number | null,"sku"?: string | null,"stock_checked_at"?: string | null,"stock_source"?: string | null,"supplier_product_id"?: string,"supplier_variant_id"?: string,"variant_key"?: string | null,"weight_g"?: number | null,"width_mm"?: number | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "catalog_variants_product_fkey"
      columns: ["workspace_id","provider","supplier_product_id"]
isOneToOne: false
      referencedRelation: "catalog_products"
      referencedColumns: ["workspace_id","provider","supplier_product_id"]
    }
                  ]
                },"connection_private": {
                  Row: {
                    "account_fingerprint": string | null,"connection_id": string,"version": number,"webhook_path_token": string,"worker_node_id": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_fingerprint"?: string | null,"connection_id": string,"version"?: number,"webhook_path_token"?: string,"worker_node_id"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "account_fingerprint"?: string | null,"connection_id"?: string,"version"?: number,"webhook_path_token"?: string,"worker_node_id"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "connection_private_connection_id_workspace_id_fkey"
      columns: ["connection_id","workspace_id"]
isOneToOne: false
      referencedRelation: "connections"
      referencedColumns: ["id","workspace_id"]
    },{
      foreignKeyName: "connection_private_worker_node_id_fkey"
      columns: ["worker_node_id"]
isOneToOne: false
      referencedRelation: "worker_nodes"
      referencedColumns: ["id"]
    }
                  ]
                },"connection_secrets": {
                  Row: {
                    "connection_id": string,"created_at": string,"kind": string,"rotated_at": string | null,"vault_secret_id": string,"version": number,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "connection_id": string,"created_at"?: string,"kind": string,"rotated_at"?: string | null,"vault_secret_id": string,"version"?: number,"workspace_id": string
                  }
                  Update: {
                    "connection_id"?: string,"created_at"?: string,"kind"?: string,"rotated_at"?: string | null,"vault_secret_id"?: string,"version"?: number,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "connection_secrets_connection_id_workspace_id_fkey"
      columns: ["connection_id","workspace_id"]
isOneToOne: false
      referencedRelation: "connections"
      referencedColumns: ["id","workspace_id"]
    }
                  ]
                },"connections": {
                  Row: {
                    "access_expires_at": string | null,"account_level": number,"connected_at": string | null,"connected_by": string | null,"created_at": string,"disconnected_at": string | null,"id": string,"ip_whitelisted": boolean,"key_hint": string | null,"label": string,"last_error_at": string | null,"last_success_at": string | null,"last_validated_at": string | null,"max_daily_points_pct": number,"points_remaining": number | null,"points_seen_at": string | null,"points_total": number | null,"points_used_today": number | null,"provider": string,"qps_limit": number,"refresh_every_hours": number | null,"refresh_expires_at": string | null,"refresh_failures": number,"refresh_paused_reason": string | null,"refresh_wait_count": number,"refresh_wait_reason": string | null,"refresh_wait_until": string | null,"status": string,"status_code": string | null,"status_message": string | null,"status_since": string,"token_renewal_failures": number,"updated_at": string,"webhook_state": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "access_expires_at"?: string | null,"account_level"?: number,"connected_at"?: string | null,"connected_by"?: string | null,"created_at"?: string,"disconnected_at"?: string | null,"id"?: string,"ip_whitelisted"?: boolean,"key_hint"?: string | null,"label": string,"last_error_at"?: string | null,"last_success_at"?: string | null,"last_validated_at"?: string | null,"max_daily_points_pct"?: number,"points_remaining"?: number | null,"points_seen_at"?: string | null,"points_total"?: number | null,"points_used_today"?: number | null,"provider": string,"qps_limit"?: number,"refresh_every_hours"?: number | null,"refresh_expires_at"?: string | null,"refresh_failures"?: number,"refresh_paused_reason"?: string | null,"refresh_wait_count"?: number,"refresh_wait_reason"?: string | null,"refresh_wait_until"?: string | null,"status"?: string,"status_code"?: string | null,"status_message"?: string | null,"status_since"?: string,"token_renewal_failures"?: number,"updated_at"?: string,"webhook_state"?: string,"workspace_id": string
                  }
                  Update: {
                    "access_expires_at"?: string | null,"account_level"?: number,"connected_at"?: string | null,"connected_by"?: string | null,"created_at"?: string,"disconnected_at"?: string | null,"id"?: string,"ip_whitelisted"?: boolean,"key_hint"?: string | null,"label"?: string,"last_error_at"?: string | null,"last_success_at"?: string | null,"last_validated_at"?: string | null,"max_daily_points_pct"?: number,"points_remaining"?: number | null,"points_seen_at"?: string | null,"points_total"?: number | null,"points_used_today"?: number | null,"provider"?: string,"qps_limit"?: number,"refresh_every_hours"?: number | null,"refresh_expires_at"?: string | null,"refresh_failures"?: number,"refresh_paused_reason"?: string | null,"refresh_wait_count"?: number,"refresh_wait_reason"?: string | null,"refresh_wait_until"?: string | null,"status"?: string,"status_code"?: string | null,"status_message"?: string | null,"status_since"?: string,"token_renewal_failures"?: number,"updated_at"?: string,"webhook_state"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "connections_provider_fkey"
      columns: ["provider"]
isOneToOne: false
      referencedRelation: "providers"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "connections_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"enrichments": {
                  Row: {
                    "created_at": string,"created_by": string | null,"data": NonNullable<Json>,"model": string | null,"product_id": string,"source": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"data": NonNullable<Json>,"model"?: string | null,"product_id": string,"source": string,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"data"?: NonNullable<Json>,"model"?: string | null,"product_id"?: string,"source"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "enrichments_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"integration_events": {
                  Row: {
                    "actor": string | null,"connection_id": string | null,"created_at": string,"id": number,"job_id": string | null,"kind": string,"message": string | null,"meta": NonNullable<Json>,"request_id": string | null,"severity": string,"visibility": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor"?: string | null,"connection_id"?: string | null,"created_at"?: string,"id"?: number,"job_id"?: string | null,"kind": string,"message"?: string | null,"meta"?: NonNullable<Json>,"request_id"?: string | null,"severity"?: string,"visibility"?: string,"workspace_id": string
                  }
                  Update: {
                    "actor"?: string | null,"connection_id"?: string | null,"created_at"?: string,"id"?: number,"job_id"?: string | null,"kind"?: string,"message"?: string | null,"meta"?: NonNullable<Json>,"request_id"?: string | null,"severity"?: string,"visibility"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "integration_events_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"live_picks": {
                  Row: {
                    "created_at": string,"data": NonNullable<Json>,"product_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"data": NonNullable<Json>,"product_id": string,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"data"?: NonNullable<Json>,"product_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "live_picks_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"pipeline_items": {
                  Row: {
                    "added_by": string | null,"created_at": string,"provider": string,"supplier_product_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "added_by"?: string | null,"created_at"?: string,"provider": string,"supplier_product_id": string,"workspace_id": string
                  }
                  Update: {
                    "added_by"?: string | null,"created_at"?: string,"provider"?: string,"supplier_product_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pipeline_items_product_fkey"
      columns: ["workspace_id","provider","supplier_product_id"]
isOneToOne: false
      referencedRelation: "catalog_products"
      referencedColumns: ["workspace_id","provider","supplier_product_id"]
    }
                  ]
                },"platform_admins": {
                  Row: {
                    "created_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"profiles": {
                  Row: {
                    "created_at": string,"display_name": string | null,"id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"display_name"?: string | null,"id": string
                  }
                  Update: {
                    "created_at"?: string,"display_name"?: string | null,"id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"providers": {
                  Row: {
                    "change_alerts": boolean,"daily_points": number | null,"key": string,"kind": string,"name": string,"page_cost": number | null,"product_cost": number | null,"qps_by_level": (number)[],"reserve_floor": number | null,"secret_forbidden": string | null,"secret_pattern": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "change_alerts"?: boolean,"daily_points"?: number | null,"key": string,"kind": string,"name": string,"page_cost"?: number | null,"product_cost"?: number | null,"qps_by_level"?: (number)[],"reserve_floor"?: number | null,"secret_forbidden"?: string | null,"secret_pattern"?: string | null
                  }
                  Update: {
                    "change_alerts"?: boolean,"daily_points"?: number | null,"key"?: string,"kind"?: string,"name"?: string,"page_cost"?: number | null,"product_cost"?: number | null,"qps_by_level"?: (number)[],"reserve_floor"?: number | null,"secret_forbidden"?: string | null,"secret_pattern"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"saved_searches": {
                  Row: {
                    "created_at": string,"created_by": string | null,"every_hours": number | null,"failures": number,"id": string,"last_run_at": string | null,"name": string,"next_run_at": string | null,"params": NonNullable<Json>,"paused_reason": string | null,"provider": string,"skipped_at": string | null,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"every_hours"?: number | null,"failures"?: number,"id"?: string,"last_run_at"?: string | null,"name": string,"next_run_at"?: string | null,"params": NonNullable<Json>,"paused_reason"?: string | null,"provider": string,"skipped_at"?: string | null,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"every_hours"?: number | null,"failures"?: number,"id"?: string,"last_run_at"?: string | null,"name"?: string,"next_run_at"?: string | null,"params"?: NonNullable<Json>,"paused_reason"?: string | null,"provider"?: string,"skipped_at"?: string | null,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "saved_searches_provider_fkey"
      columns: ["provider"]
isOneToOne: false
      referencedRelation: "providers"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "saved_searches_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"sync_job_items": {
                  Row: {
                    "attempts": number,"changed_count": number,"connection_id": string,"created_at": string,"id": number,"item_key": string,"job_id": string,"last_error": string | null,"last_error_code": string | null,"new_count": number,"points_used": number,"seen_count": number,"status": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"changed_count"?: number,"connection_id": string,"created_at"?: string,"id"?: number,"item_key": string,"job_id": string,"last_error"?: string | null,"last_error_code"?: string | null,"new_count"?: number,"points_used"?: number,"seen_count"?: number,"status"?: string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "attempts"?: number,"changed_count"?: number,"connection_id"?: string,"created_at"?: string,"id"?: number,"item_key"?: string,"job_id"?: string,"last_error"?: string | null,"last_error_code"?: string | null,"new_count"?: number,"points_used"?: number,"seen_count"?: number,"status"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sync_job_items_connection_id_workspace_id_fkey"
      columns: ["connection_id","workspace_id"]
isOneToOne: false
      referencedRelation: "connections"
      referencedColumns: ["id","workspace_id"]
    },{
      foreignKeyName: "sync_job_items_job_id_fkey"
      columns: ["job_id"]
isOneToOne: false
      referencedRelation: "sync_jobs"
      referencedColumns: ["id"]
    }
                  ]
                },"sync_jobs": {
                  Row: {
                    "attempts": number,"cancel_requested": boolean,"claims": number,"connection_id": string,"created_at": string,"cursor": Json | null,"deferrals": number,"error_code": string | null,"error_message": string | null,"finished_at": string | null,"heartbeat_at": string | null,"id": string,"idempotency_key": string | null,"kind": string,"lease_expires_at": string | null,"lease_token": string | null,"locked_at": string | null,"locked_by": string | null,"locked_node": string | null,"max_attempts": number,"pages_planned": number | null,"params": NonNullable<Json>,"points_used": number,"priority": number,"requested_by": string | null,"run_after": string,"search_id": string | null,"started_at": string | null,"status": string,"title": string | null,"trigger": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"cancel_requested"?: boolean,"claims"?: number,"connection_id": string,"created_at"?: string,"cursor"?: Json | null,"deferrals"?: number,"error_code"?: string | null,"error_message"?: string | null,"finished_at"?: string | null,"heartbeat_at"?: string | null,"id"?: string,"idempotency_key"?: string | null,"kind": string,"lease_expires_at"?: string | null,"lease_token"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"locked_node"?: string | null,"max_attempts"?: number,"pages_planned"?: number | null,"params"?: NonNullable<Json>,"points_used"?: number,"priority"?: number,"requested_by"?: string | null,"run_after"?: string,"search_id"?: string | null,"started_at"?: string | null,"status"?: string,"title"?: string | null,"trigger"?: string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "attempts"?: number,"cancel_requested"?: boolean,"claims"?: number,"connection_id"?: string,"created_at"?: string,"cursor"?: Json | null,"deferrals"?: number,"error_code"?: string | null,"error_message"?: string | null,"finished_at"?: string | null,"heartbeat_at"?: string | null,"id"?: string,"idempotency_key"?: string | null,"kind"?: string,"lease_expires_at"?: string | null,"lease_token"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"locked_node"?: string | null,"max_attempts"?: number,"pages_planned"?: number | null,"params"?: NonNullable<Json>,"points_used"?: number,"priority"?: number,"requested_by"?: string | null,"run_after"?: string,"search_id"?: string | null,"started_at"?: string | null,"status"?: string,"title"?: string | null,"trigger"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sync_jobs_connection_id_workspace_id_fkey"
      columns: ["connection_id","workspace_id"]
isOneToOne: false
      referencedRelation: "connections"
      referencedColumns: ["id","workspace_id"]
    },{
      foreignKeyName: "sync_jobs_locked_node_fkey"
      columns: ["locked_node"]
isOneToOne: false
      referencedRelation: "worker_nodes"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sync_jobs_search_id_fkey"
      columns: ["search_id"]
isOneToOne: false
      referencedRelation: "saved_searches"
      referencedColumns: ["id"]
    }
                  ]
                },"webhook_hints": {
                  Row: {
                    "connection_id": string,"first_seen_at": string,"hits": number,"last_seen_at": string,"provider": string,"supplier_product_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "connection_id": string,"first_seen_at"?: string,"hits"?: number,"last_seen_at"?: string,"provider": string,"supplier_product_id": string,"workspace_id": string
                  }
                  Update: {
                    "connection_id"?: string,"first_seen_at"?: string,"hits"?: number,"last_seen_at"?: string,"provider"?: string,"supplier_product_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "webhook_hints_connection_fkey"
      columns: ["connection_id","workspace_id","provider"]
isOneToOne: false
      referencedRelation: "connections"
      referencedColumns: ["id","workspace_id","provider"]
    }
                  ]
                },"webhook_inbox": {
                  Row: {
                    "body": string | null,"body_sha256": string,"connection_id": string,"id": number,"received_at": string,"sign": string,"status": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body"?: string | null,"body_sha256": string,"connection_id": string,"id"?: number,"received_at"?: string,"sign": string,"status"?: string,"workspace_id": string
                  }
                  Update: {
                    "body"?: string | null,"body_sha256"?: string,"connection_id"?: string,"id"?: number,"received_at"?: string,"sign"?: string,"status"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "webhook_inbox_connection_id_workspace_id_fkey"
      columns: ["connection_id","workspace_id"]
isOneToOne: false
      referencedRelation: "connections"
      referencedColumns: ["id","workspace_id"]
    }
                  ]
                },"worker_nodes": {
                  Row: {
                    "assigned_accounts": number,"capacity_accounts": number,"created_at": string,"db_role": string,"id": string,"label": string,"last_seen_at": string | null,"public_key": string | null,"status": string,"version": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_accounts"?: number,"capacity_accounts"?: number,"created_at"?: string,"db_role": string,"id"?: string,"label": string,"last_seen_at"?: string | null,"public_key"?: string | null,"status"?: string,"version"?: string | null
                  }
                  Update: {
                    "assigned_accounts"?: number,"capacity_accounts"?: number,"created_at"?: string,"db_role"?: string,"id"?: string,"label"?: string,"last_seen_at"?: string | null,"public_key"?: string | null,"status"?: string,"version"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"workspace_budget_caps": {
                  Row: {
                    "cap_pct": number,"pool": string,"set_at": string,"set_by": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cap_pct": number,"pool": string,"set_at"?: string,"set_by"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "cap_pct"?: number,"pool"?: string,"set_at"?: string,"set_by"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_budget_caps_pool_fkey"
      columns: ["pool"]
isOneToOne: false
      referencedRelation: "providers"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "workspace_budget_caps_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspace_invites": {
                  Row: {
                    "accepted_at": string | null,"created_at": string,"email": string,"expires_at": string,"id": string,"invited_by": string | null,"role": string,"token": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"created_at"?: string,"email": string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"role"?: string,"token"?: string,"workspace_id": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"created_at"?: string,"email"?: string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"role"?: string,"token"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_invites_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspace_members": {
                  Row: {
                    "created_at": string,"role": string,"user_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"role": string,"user_id": string,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"role"?: string,"user_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_members_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspace_products": {
                  Row: {
                    "approved": boolean,"approved_at": string | null,"approved_by": string | null,"notes": string | null,"product_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approved"?: boolean,"approved_at"?: string | null,"approved_by"?: string | null,"notes"?: string | null,"product_id": string,"workspace_id": string
                  }
                  Update: {
                    "approved"?: boolean,"approved_at"?: string | null,"approved_by"?: string | null,"notes"?: string | null,"product_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_products_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspace_settings": {
                  Row: {
                    "settings": NonNullable<Json>,"updated_at": string,"updated_by": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "settings"?: NonNullable<Json>,"updated_at"?: string,"updated_by"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "settings"?: NonNullable<Json>,"updated_at"?: string,"updated_by"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_settings_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: true
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspaces": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"name": string,"onboarded": boolean,"plan": string,"store_domain": string | null,"target_region": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"onboarded"?: boolean,"plan"?: string,"store_domain"?: string | null,"target_region"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"onboarded"?: boolean,"plan"?: string,"store_domain"?: string | null,"target_region"?: string
                  }
                  Relationships: [
                    
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "_ai_copy_facts":
{ Args: { "p_pid": string,"p_provider": string,"p_workspace": string }; Returns: Json
                           },
"_ai_hour_cap":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"_ai_limit_cents":
{ Args: { "p_workspace": string }; Returns: number
                           },
"_ai_month_start":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"_ai_reserve_micro":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"_backoff_seconds":
{ Args: { "p_attempts": number }; Returns: number
                           },
"_budget_ceiling":
{ Args: { "p_base": number,"p_provider": string,"p_workspace": string }; Returns: number
                           },
"_budget_floor_room":
{ Args: { "p_provider": string,"p_workspace": string }; Returns: number
                           },
"_budget_limit":
{ Args: { "p_pct": number,"p_provider": string,"p_total": number }; Returns: number
                           },
"_budget_limit_for":
{ Args: { "p_base": number,"p_provider": string,"p_total": number,"p_workspace": string }; Returns: number
                           },
"_budget_period_key":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"_budget_remaining":
{ Args: { "p_pct": number,"p_provider": string,"p_total": number,"p_workspace": string }; Returns: number
                           },
"_budget_reserve_points":
{ Args: { "p_provider": string,"p_total": number }; Returns: number
                           },
"_budget_resets_at":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"_budget_share":
{ Args: { "p_base": number,"p_provider": string,"p_workspace": string }; Returns: number
                           },
"_caller_node":
{ Args: Record<PropertyKey, never>; Returns: {
              "assigned_accounts": number,
"capacity_accounts": number,
"created_at": string,
"db_role": string,
"id": string,
"label": string,
"last_seen_at": string | null,
"public_key": string | null,
"status": string,
"version": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "worker_nodes"
        isOneToOne: true
        isSetofReturn: false
      } },
"_calling_role":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"_clean_text":
{ Args: { "n": number,"t": string }; Returns: string
                           },
"_connection_provider":
{ Args: { "p_connection": string }; Returns: string
                           },
"_connection_wipe":
{ Args: { "p_actor": string,"p_connection": string,"p_reason": string }; Returns: undefined
                           },
"_discovery_params":
{ Args: { "p": Json }; Returns: Json
                           },
"_emit_event":
{ Args: { "p_actor": string,"p_conn": string,"p_kind": string,"p_meta": Json,"p_msg": string,"p_req": string,"p_sev": string,"p_vis": string,"p_ws": string }; Returns: undefined
                           },
"_is_supplier":
{ Args: { "p_key": string }; Returns: boolean
                           },
"_job_event":
{ Args: { "j": Omit<Database["public"]['Tables']["sync_jobs"]['Row'], Database["public"]['Tables']["sync_jobs"]['ComputedFields']>,"p_kind": string,"p_meta": Json,"p_msg": string,"p_sev": string,"p_vis": string }; Returns: undefined
                           },
"_job_fence":
{ Args: { "p_job": string,"p_token": string }; Returns: {
              "attempts": number,
"cancel_requested": boolean,
"claims": number,
"connection_id": string,
"created_at": string,
"cursor": Json | null,
"deferrals": number,
"error_code": string | null,
"error_message": string | null,
"finished_at": string | null,
"heartbeat_at": string | null,
"id": string,
"idempotency_key": string | null,
"kind": string,
"lease_expires_at": string | null,
"lease_token": string | null,
"locked_at": string | null,
"locked_by": string | null,
"locked_node": string | null,
"max_attempts": number,
"pages_planned": number | null,
"params": NonNullable<Json>,
"points_used": number,
"priority": number,
"requested_by": string | null,
"run_after": string,
"search_id": string | null,
"started_at": string | null,
"status": string,
"title": string | null,
"trigger": string,
"updated_at": string,
"workspace_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "sync_jobs"
        isOneToOne: true
        isSetofReturn: false
      } },
"_job_for_state":
{ Args: { "p_job": string,"p_token": string }; Returns: {
              "attempts": number,
"cancel_requested": boolean,
"claims": number,
"connection_id": string,
"created_at": string,
"cursor": Json | null,
"deferrals": number,
"error_code": string | null,
"error_message": string | null,
"finished_at": string | null,
"heartbeat_at": string | null,
"id": string,
"idempotency_key": string | null,
"kind": string,
"lease_expires_at": string | null,
"lease_token": string | null,
"locked_at": string | null,
"locked_by": string | null,
"locked_node": string | null,
"max_attempts": number,
"pages_planned": number | null,
"params": NonNullable<Json>,
"points_used": number,
"priority": number,
"requested_by": string | null,
"run_after": string,
"search_id": string | null,
"started_at": string | null,
"status": string,
"title": string | null,
"trigger": string,
"updated_at": string,
"workspace_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "sync_jobs"
        isOneToOne: true
        isSetofReturn: false
      } },
"_job_terminal_failure":
{ Args: { "j": Omit<Database["public"]['Tables']["sync_jobs"]['Row'], Database["public"]['Tables']["sync_jobs"]['ComputedFields']>,"p_code": string,"p_msg": string }; Returns: undefined
                           },
"_num_or_null":
{ Args: { "e": Json,"lim"?: number }; Returns: number
                           },
"_open_failures":
{ Args: { "p_workspace": string }; Returns: {
              "base_params": Json,"code": string,"failed_at": string,"ident": string,"item_id": number,"item_key": string,"job_id": string,"job_kind": string,"job_title": string,"provider": string,"search_id": string
            }[]
                           },
"_page_cost":
{ Args: { "p_key": string }; Returns: number
                           },
"_product_cost":
{ Args: { "p_key": string }; Returns: number
                           },
"_provider_name":
{ Args: { "p_key": string }; Returns: string
                           },
"_record_unreached":
{ Args: { "j": Omit<Database["public"]['Tables']["sync_jobs"]['Row'], Database["public"]['Tables']["sync_jobs"]['ComputedFields']>,"p_code": string }; Returns: undefined
                           },
"_saved_search_params":
{ Args: { "p": Json }; Returns: Json
                           },
"_strip_html":
{ Args: { "n": number,"t": string }; Returns: string
                           },
"_webhook_reset":
{ Args: { "p_connection": string,"p_workspace": string }; Returns: undefined
                           },
"accept_invite":
{ Args: { "p_token": string }; Returns: string
                           },
"ai_copy_begin":
{ Args: { "p_job": string,"p_token": string }; Returns: Json
                           },
"ai_copy_drafts":
{ Args: { "p_workspace": string }; Returns: {
              "content": Json,"created_at": string,"flags": Json,"in_exports": boolean,"model": string,"provider": string,"request_id": string,"stale": boolean,"supplier_product_id": string
            }[]
                           },
"ai_copy_finish":
{ Args: { "p_content": Json,"p_flags": Json,"p_input_tokens": number,"p_job": string,"p_model": string,"p_outcome": string,"p_output_tokens": number,"p_token": string }; Returns: boolean
                           },
"ai_copy_not_billed":
{ Args: { "p_job": string,"p_outcome": string,"p_token": string }; Returns: boolean
                           },
"ai_copy_request":
{ Args: { "p_pid": string,"p_provider": string,"p_workspace": string }; Returns: string
                           },
"ai_copy_unsent":
{ Args: { "p_job": string,"p_token": string }; Returns: boolean
                           },
"ai_draft_use":
{ Args: { "p_pid": string,"p_provider": string,"p_request": string,"p_use": boolean,"p_workspace": string }; Returns: undefined
                           },
"ai_read_key":
{ Args: { "p_job": string,"p_token": string }; Returns: string
                           },
"ai_set_monthly_limit":
{ Args: { "p_cents": number,"p_workspace": string }; Returns: undefined
                           },
"ai_usage":
{ Args: { "p_workspace": string }; Returns: Json
                           },
"audit_write":
{ Args: { "p_action": string,"p_meta"?: Json,"p_target"?: string,"p_workspace": string }; Returns: undefined
                           },
"budget_breakdown":
{ Args: { "p_provider": string,"p_workspace": string }; Returns: {
              "kind": string,"period_key": string,"points": number
            }[]
                           },
"budget_override":
{ Args: { "p_expires_at"?: string,"p_pct": number,"p_provider": string,"p_reason"?: string,"p_workspace": string }; Returns: undefined
                           },
"budget_receipts":
{ Args: { "p_limit"?: number,"p_provider": string,"p_workspace": string }; Returns: {
              "at": string,"entry_id": number,"held": number,"job_id": string,"job_kind": string,"pct": number,"period_key": string,"points": number,"status": string
            }[]
                           },
"budget_set_cap":
{ Args: { "p_pct": number,"p_provider": string,"p_workspace": string }; Returns: undefined
                           },
"budget_status":
{ Args: { "p_provider": string,"p_workspace": string }; Returns: {
              "blocked_by": string,"cap_pct": number,"ceiling_pct": number,"floor_room": number,"limit": number,"override_until": string,"period_key": string,"remaining": number,"reserve_points": number,"reserved": number,"resets_at": string,"share_pct": number,"state": string,"supplier_remaining": number,"supplier_seen_at": string,"supplier_total": number,"supplier_used_today": number,"used": number
            }[]
                           },
"cancel_sync_job":
{ Args: { "p_job": string }; Returns: string
                           },
"catalog_selection_clear":
{ Args: { "p_workspace": string }; Returns: number
                           },
"catalog_selection_set":
{ Args: { "p_pid": string,"p_provider": string,"p_selected": boolean,"p_workspace": string }; Returns: boolean
                           },
"catalog_track_set":
{ Args: { "p_pids": (string)[],"p_provider": string,"p_tracked": boolean,"p_workspace": string }; Returns: number
                           },
"claim_sync_job":
{ Args: { "p_lease_seconds"?: number,"p_worker": string }; Returns: {
              "claim_token": string,"conn_id": string,"job_attempts": number,"job_cursor": Json,"job_id": string,"job_kind": string,"job_params": Json,"lease_until": string,"ws_id": string
            }[]
                           },
"complete_job":
{ Args: { "p_job": string,"p_token": string }; Returns: boolean
                           },
"connection_assign_node":
{ Args: { "p_connection": string,"p_node": string }; Returns: undefined
                           },
"connection_connect":
{ Args: { "p_account_level": number,"p_label": string,"p_provider": string,"p_secret": string,"p_workspace": string }; Returns: string
                           },
"connection_create":
{ Args: { "p_account_level"?: number,"p_label": string,"p_provider": string,"p_workspace": string }; Returns: string
                           },
"connection_mark_active":
{ Args: { "p_access_expires_at": string,"p_job": string,"p_refresh_expires_at": string,"p_token": string }; Returns: undefined
                           },
"connection_purge":
{ Args: { "p_connection": string }; Returns: undefined
                           },
"connection_read_secret":
{ Args: { "p_connection": string,"p_kind": string }; Returns: string
                           },
"connection_record_points":
{ Args: { "p_job": string,"p_remaining": number,"p_token": string,"p_total": number,"p_used": number }; Returns: undefined
                           },
"connection_reopen":
{ Args: { "p_job": string,"p_token": string }; Returns: boolean
                           },
"connection_request_disconnect":
{ Args: { "p_connection": string }; Returns: undefined
                           },
"connection_request_validation":
{ Args: { "p_connection": string }; Returns: undefined
                           },
"connection_set_fingerprint":
{ Args: { "p_fingerprint": string,"p_job": string,"p_token": string }; Returns: boolean
                           },
"connection_set_refresh":
{ Args: { "p_connection": string,"p_hours": number }; Returns: undefined
                           },
"connection_set_status":
{ Args: { "p_code": string,"p_job": string,"p_message": string,"p_status": string,"p_token": string }; Returns: undefined
                           },
"connection_set_webhooks":
{ Args: { "p_connection": string,"p_enabled": boolean }; Returns: string
                           },
"connection_store_derived":
{ Args: { "p_connection": string,"p_kind": string,"p_secret": string }; Returns: undefined
                           },
"connection_store_secret":
{ Args: { "p_connection": string,"p_secret": string }; Returns: undefined
                           },
"create_workspace":
{ Args: { "p_name": string }; Returns: string
                           },
"discovery_begin":
{ Args: { "p_job": string,"p_token": string }; Returns: {
              "conn_status": string,"done_pages": (number)[],"points_used": number
            }[]
                           },
"discovery_commit_page":
{ Args: { "p_job": string,"p_page": number,"p_pages_planned": number,"p_points": number,"p_rows": Json,"p_token": string }; Returns: {
              "inserted": number,"rejected": number,"unchanged": number,"updated": number
            }[]
                           },
"discovery_fail_page":
{ Args: { "p_code": string,"p_job": string,"p_message": string,"p_page": number,"p_points": number,"p_token": string }; Returns: string
                           },
"dismiss_failed_items":
{ Args: { "p_items": (number)[],"p_workspace": string }; Returns: number
                           },
"emit_integration_event":
{ Args: { "p_connection": string,"p_kind": string,"p_message": string,"p_meta"?: Json,"p_request_id"?: string,"p_severity": string,"p_visibility": string }; Returns: undefined
                           },
"enqueue_discovery":
{ Args: { "p_connection": string,"p_idempotency_key"?: string,"p_params": Json }; Returns: string
                           },
"enqueue_due_recoveries":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"enqueue_due_refreshes":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"enqueue_due_saved_searches":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"enqueue_due_token_refreshes":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"enqueue_due_webhook_refreshes":
{ Args: { "p_window_seconds"?: number }; Returns: number
                           },
"enqueue_due_webhook_syncs":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"enqueue_hydrate":
{ Args: { "p_connection": string,"p_pids": (string)[] }; Returns: string
                           },
"expire_budget_reservations":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"expire_stale_verifications":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"fail_job":
{ Args: { "p_burn_attempt"?: boolean,"p_code": string,"p_job": string,"p_message": string,"p_retry_in_seconds"?: number,"p_retryable"?: boolean,"p_token": string }; Returns: string
                           },
"failed_items":
{ Args: { "p_limit"?: number,"p_workspace": string }; Returns: {
              "code": string,"failed_at": string,"group_key": string,"group_label": string,"item_id": number,"item_key": string,"job_id": string,"job_kind": string,"label": string,"total": number
            }[]
                           },
"heartbeat_job":
{ Args: { "p_job": string,"p_lease_seconds"?: number,"p_token": string }; Returns: {
              "alive": boolean,"should_cancel": boolean
            }[]
                           },
"hydrate_begin":
{ Args: { "p_job": string,"p_token": string }; Returns: {
              "conn_status": string,"done_pids": (string)[],"points_used": number
            }[]
                           },
"hydrate_commit_product":
{ Args: { "p_detail": Json,"p_job": string,"p_pid": string,"p_points": number,"p_token": string }; Returns: {
              "inventories": number,"outcome": string,"rejected": number,"truncated": number,"variants": number
            }[]
                           },
"hydrate_fail_item":
{ Args: { "p_code": string,"p_job": string,"p_message": string,"p_pid": string,"p_points": number,"p_terminal"?: boolean,"p_token": string }; Returns: string
                           },
"inbox_insert_webhook":
{ Args: { "p_body": string,"p_connection": string,"p_path_token": string,"p_sign": string }; Returns: undefined
                           },
"is_member":
{ Args: { "min_role"?: string,"ws": string }; Returns: boolean
                           },
"is_platform_admin":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"job_should_yield":
{ Args: { "p_job": string,"p_token": string }; Returns: boolean
                           },
"job_store_derived":
{ Args: { "p_job": string,"p_kind": string,"p_secret": string,"p_token": string }; Returns: undefined
                           },
"ops_health":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"pipeline_products":
{ Args: { "p_workspace": string }; Returns: {
              "added_at": string,"availability": string,"category_path": string,"currency": string,"delivery_max": number,"delivery_min": number,"description_text": string,"hydrated_at": string,"image_urls": (string)[],"listed_count": number,"package_weight_g": number,"provider": string,"sku": string,"supplier_name": string,"supplier_product_id": string,"title": string,"variants": Json,"weight_g": number
            }[]
                           },
"pipeline_set":
{ Args: { "p_on": boolean,"p_pids": (string)[],"p_provider": string,"p_workspace": string }; Returns: number
                           },
"reap_expired_leases":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"redact_text":
{ Args: { "t": string }; Returns: string
                           },
"release_job":
{ Args: { "p_delay_seconds"?: number,"p_job": string,"p_token": string }; Returns: boolean
                           },
"release_reservation":
{ Args: { "p_job": string,"p_reservation": string,"p_token": string }; Returns: boolean
                           },
"request_retry_failed":
{ Args: { "p_job": string }; Returns: string
                           },
"request_retry_items":
{ Args: { "p_items": (number)[],"p_workspace": string }; Returns: string
                           },
"reserve_budget":
{ Args: { "p_amount": number,"p_job": string,"p_ref"?: string,"p_token": string }; Returns: {
              "remaining": number,"reservation_id": string,"resets_at": string
            }[]
                           },
"role_rank":
{ Args: { "r": string }; Returns: number
                           },
"saved_search_create":
{ Args: { "p_every_hours"?: number,"p_name": string,"p_params": Json,"p_provider": string,"p_workspace": string }; Returns: string
                           },
"saved_search_delete":
{ Args: { "p_search": string }; Returns: undefined
                           },
"saved_search_run":
{ Args: { "p_search": string }; Returns: string
                           },
"saved_search_set_schedule":
{ Args: { "p_every_hours": number,"p_search": string }; Returns: undefined
                           },
"settle_budget":
{ Args: { "p_actual": number,"p_job": string,"p_reservation": string,"p_token": string }; Returns: boolean
                           },
"shares_workspace":
{ Args: { "other": string }; Returns: boolean
                           },
"webhook_inbox_pending":
{ Args: { "p_limit"?: number }; Returns: {
              "conn_id": string,"inbox_id": number,"provider": string,"raw_body": string,"signature": string
            }[]
                           },
"webhook_inbox_resolve":
{ Args: { "p_id": number,"p_ok": boolean,"p_pids"?: (string)[],"p_vids"?: (string)[] }; Returns: number
                           },
"webhook_sync_begin":
{ Args: { "p_job": string,"p_token": string }; Returns: {
              "conn_status": string,"path_token": string,"to_subscribe": (string)[],"to_unsubscribe": (string)[],"webhook_state": string
            }[]
                           },
"webhook_sync_disabled":
{ Args: { "p_job": string,"p_token": string }; Returns: undefined
                           },
"webhook_sync_registered":
{ Args: { "p_job": string,"p_token": string }; Returns: string
                           },
"webhook_sync_subscribed":
{ Args: { "p_attempted": (string)[],"p_job": string,"p_ok": (string)[],"p_token": string }; Returns: undefined
                           },
"webhook_sync_unsubscribed":
{ Args: { "p_job": string,"p_pids": (string)[],"p_token": string }; Returns: undefined
                           },
"worker_heartbeat":
{ Args: { "p_version"?: string }; Returns: {
              "assigned": number,"capacity": number,"node_id": string,"node_status": string
            }[]
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            
          }
        }
} as const
