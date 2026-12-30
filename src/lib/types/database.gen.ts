export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      auth_sign_in_requests: {
        Row: {
          created_at: string
          email_hash: string
          id: number
          ip_hash: string | null
          outcome: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email_hash: string
          id?: never
          ip_hash?: string | null
          outcome: string
        }
        Update: {
          created_at?: string
          email_hash?: string
          id?: never
          ip_hash?: string | null
          outcome?: string
        }
        Relationships: []
      }
      billing_audit_log: {
        Row: {
          actor_client_id: string | null
          actor_kind: string
          actor_ref: string | null
          actor_user_id: string | null
          billing_line_item_id: string | null
          billing_period_id: string | null
          created_at: string
          details: NonNullable<Json>
          event_type: Database["public"]["Enums"]["billing_audit_event_type"]
          id: string
          org_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_client_id?: string | null
          actor_kind?: string
          actor_ref?: string | null
          actor_user_id?: string | null
          billing_line_item_id?: string | null
          billing_period_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          event_type: Database["public"]["Enums"]["billing_audit_event_type"]
          id?: string
          org_id?: string | null
        }
        Update: {
          actor_client_id?: string | null
          actor_kind?: string
          actor_ref?: string | null
          actor_user_id?: string | null
          billing_line_item_id?: string | null
          billing_period_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          event_type?: Database["public"]["Enums"]["billing_audit_event_type"]
          id?: string
          org_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "billing_audit_log_billing_line_item_id_fkey"
            columns: ["billing_line_item_id"]
            isOneToOne: false
            referencedRelation: "billing_line_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "billing_audit_log_billing_period_id_fkey"
            columns: ["billing_period_id"]
            isOneToOne: false
            referencedRelation: "billing_periods"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "billing_audit_log_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      billing_line_items: {
        Row: {
          billing_period_id: string
          created_at: string
          device_id: string | null
          end_kwh: number | null
          entered_at: string | null
          entered_by_user_id: string | null
          id: string
          invoice_number: string | null
          issue_date: string | null
          manual_reason: string | null
          net_amount: number | null
          paid_at: string | null
          paid_by_user_id: string | null
          payment_failed_at: string | null
          payment_notes: string | null
          payment_refunded_at: string | null
          payment_status: Database["public"]["Enums"]["billing_line_item_payment_status"]
          pesapal_order_id: string | null
          pesapal_redirect_url: string | null
          reading_source: Database["public"]["Enums"]["billing_line_item_reading_source"]
          service_charge_amount: number | null
          short_slug: string | null
          start_kwh: number | null
          synthetic: boolean
          tax_amount: number | null
          tax_rate: number | null
          tenant_id: string
          tier_breakdown: NonNullable<Json>
          total_amount: number
          updated_at: string
          usage_kwh: number | null
        }
        ComputedFields: never
        Insert: {
          billing_period_id: string
          created_at?: string
          device_id?: string | null
          end_kwh?: number | null
          entered_at?: string | null
          entered_by_user_id?: string | null
          id?: string
          invoice_number?: string | null
          issue_date?: string | null
          manual_reason?: string | null
          net_amount?: number | null
          paid_at?: string | null
          paid_by_user_id?: string | null
          payment_failed_at?: string | null
          payment_notes?: string | null
          payment_refunded_at?: string | null
          payment_status?: Database["public"]["Enums"]["billing_line_item_payment_status"]
          pesapal_order_id?: string | null
          pesapal_redirect_url?: string | null
          reading_source?: Database["public"]["Enums"]["billing_line_item_reading_source"]
          service_charge_amount?: number | null
          short_slug?: string | null
          start_kwh?: number | null
          synthetic?: boolean
          tax_amount?: number | null
          tax_rate?: number | null
          tenant_id: string
          tier_breakdown?: NonNullable<Json>
          total_amount?: number
          updated_at?: string
          usage_kwh?: number | null
        }
        Update: {
          billing_period_id?: string
          created_at?: string
          device_id?: string | null
          end_kwh?: number | null
          entered_at?: string | null
          entered_by_user_id?: string | null
          id?: string
          invoice_number?: string | null
          issue_date?: string | null
          manual_reason?: string | null
          net_amount?: number | null
          paid_at?: string | null
          paid_by_user_id?: string | null
          payment_failed_at?: string | null
          payment_notes?: string | null
          payment_refunded_at?: string | null
          payment_status?: Database["public"]["Enums"]["billing_line_item_payment_status"]
          pesapal_order_id?: string | null
          pesapal_redirect_url?: string | null
          reading_source?: Database["public"]["Enums"]["billing_line_item_reading_source"]
          service_charge_amount?: number | null
          short_slug?: string | null
          start_kwh?: number | null
          synthetic?: boolean
          tax_amount?: number | null
          tax_rate?: number | null
          tenant_id?: string
          tier_breakdown?: NonNullable<Json>
          total_amount?: number
          updated_at?: string
          usage_kwh?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "billing_line_items_billing_period_id_fkey"
            columns: ["billing_period_id"]
            isOneToOne: false
            referencedRelation: "billing_periods"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "billing_line_items_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "billing_line_items_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "microgrid_shared_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "billing_line_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      billing_periods: {
        Row: {
          closed_at: string | null
          created_at: string
          end_date: string
          id: string
          microgrid_id: string
          rate_schedule_id: string | null
          start_date: string
          status: Database["public"]["Enums"]["billing_period_status"]
          timezone: string
        }
        ComputedFields: never
        Insert: {
          closed_at?: string | null
          created_at?: string
          end_date: string
          id?: string
          microgrid_id: string
          rate_schedule_id?: string | null
          start_date: string
          status?: Database["public"]["Enums"]["billing_period_status"]
          timezone?: string
        }
        Update: {
          closed_at?: string | null
          created_at?: string
          end_date?: string
          id?: string
          microgrid_id?: string
          rate_schedule_id?: string | null
          start_date?: string
          status?: Database["public"]["Enums"]["billing_period_status"]
          timezone?: string
        }
        Relationships: [
          {
            foreignKeyName: "billing_periods_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "billing_periods_rate_schedule_id_fkey"
            columns: ["rate_schedule_id"]
            isOneToOne: false
            referencedRelation: "rate_schedules"
            referencedColumns: ["id"]
          },
        ]
      }
      check_lines: {
        Row: {
          id: string
          look_for: string
          org_id: string
          position: number
          reading_max: number | null
          reading_min: number | null
          reading_unit: string | null
          ref: string
          section: string
          title: string
          version_id: string
          what: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          look_for: string
          org_id: string
          position: number
          reading_max?: number | null
          reading_min?: number | null
          reading_unit?: string | null
          ref: string
          section: string
          title: string
          version_id: string
          what: string
        }
        Update: {
          id?: string
          look_for?: string
          org_id?: string
          position?: number
          reading_max?: number | null
          reading_min?: number | null
          reading_unit?: string | null
          ref?: string
          section?: string
          title?: string
          version_id?: string
          what?: string
        }
        Relationships: [
          {
            foreignKeyName: "check_lines_version"
            columns: ["version_id", "org_id"]
            isOneToOne: false
            referencedRelation: "check_list_versions"
            referencedColumns: ["id", "org_id"]
          },
        ]
      }
      check_list_versions: {
        Row: {
          check_list_id: string
          frozen_at: string | null
          id: string
          imported_at: string
          imported_by: string | null
          line_count: number
          org_id: string
          version: string
        }
        ComputedFields: never
        Insert: {
          check_list_id: string
          frozen_at?: string | null
          id?: string
          imported_at?: string
          imported_by?: string | null
          line_count: number
          org_id: string
          version: string
        }
        Update: {
          check_list_id?: string
          frozen_at?: string | null
          id?: string
          imported_at?: string
          imported_by?: string | null
          line_count?: number
          org_id?: string
          version?: string
        }
        Relationships: [
          {
            foreignKeyName: "check_list_versions_list"
            columns: ["check_list_id", "org_id"]
            isOneToOne: false
            referencedRelation: "check_lists"
            referencedColumns: ["id", "org_id"]
          },
        ]
      }
      check_lists: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          name: string
          org_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          org_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          org_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "check_lists_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      check_photos: {
        Row: {
          added_at: string
          added_by: string | null
          bytes: number
          content_type: string
          height: number | null
          id: string
          org_id: string
          result_id: string
          storage_path: string
          taken_at: string | null
          width: number | null
        }
        ComputedFields: never
        Insert: {
          added_at?: string
          added_by?: string | null
          bytes: number
          content_type: string
          height?: number | null
          id: string
          org_id: string
          result_id: string
          storage_path: string
          taken_at?: string | null
          width?: number | null
        }
        Update: {
          added_at?: string
          added_by?: string | null
          bytes?: number
          content_type?: string
          height?: number | null
          id?: string
          org_id?: string
          result_id?: string
          storage_path?: string
          taken_at?: string | null
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "check_photos_result"
            columns: ["result_id", "org_id"]
            isOneToOne: false
            referencedRelation: "check_results"
            referencedColumns: ["id", "org_id"]
          },
        ]
      }
      check_result_changes: {
        Row: {
          changed_at: string
          changed_by: string | null
          id: string
          new_comment: string | null
          new_reading_value: number | null
          new_status: string
          old_comment: string | null
          old_reading_value: number | null
          old_status: string
          org_id: string
          result_id: string
          revision: number
        }
        ComputedFields: never
        Insert: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          new_comment?: string | null
          new_reading_value?: number | null
          new_status: string
          old_comment?: string | null
          old_reading_value?: number | null
          old_status: string
          org_id: string
          result_id: string
          revision: number
        }
        Update: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          new_comment?: string | null
          new_reading_value?: number | null
          new_status?: string
          old_comment?: string | null
          old_reading_value?: number | null
          old_status?: string
          org_id?: string
          result_id?: string
          revision?: number
        }
        Relationships: [
          {
            foreignKeyName: "check_result_changes_result"
            columns: ["result_id", "org_id"]
            isOneToOne: false
            referencedRelation: "check_results"
            referencedColumns: ["id", "org_id"]
          },
        ]
      }
      check_results: {
        Row: {
          comment: string | null
          id: string
          line_id: string
          org_id: string
          reading_unit: string | null
          reading_value: number | null
          recorded_at: string | null
          recorded_by: string | null
          revision: number
          run_id: string
          status: string
        }
        ComputedFields: never
        Insert: {
          comment?: string | null
          id?: string
          line_id: string
          org_id: string
          reading_unit?: string | null
          reading_value?: number | null
          recorded_at?: string | null
          recorded_by?: string | null
          revision?: number
          run_id: string
          status?: string
        }
        Update: {
          comment?: string | null
          id?: string
          line_id?: string
          org_id?: string
          reading_unit?: string | null
          reading_value?: number | null
          recorded_at?: string | null
          recorded_by?: string | null
          revision?: number
          run_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "check_results_line_id_fkey"
            columns: ["line_id"]
            isOneToOne: false
            referencedRelation: "check_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "check_results_run"
            columns: ["run_id", "org_id"]
            isOneToOne: false
            referencedRelation: "check_runs"
            referencedColumns: ["id", "org_id"]
          },
        ]
      }
      check_runs: {
        Row: {
          id: string
          microgrid_id: string
          org_id: string
          started_at: string
          started_by: string | null
          status: string
          submitted_at: string | null
          submitted_by: string | null
          title: string | null
          version_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          microgrid_id: string
          org_id: string
          started_at?: string
          started_by?: string | null
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          title?: string | null
          version_id: string
        }
        Update: {
          id?: string
          microgrid_id?: string
          org_id?: string
          started_at?: string
          started_by?: string | null
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          title?: string | null
          version_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "check_runs_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "check_runs_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "check_runs_version"
            columns: ["version_id", "org_id"]
            isOneToOne: false
            referencedRelation: "check_list_versions"
            referencedColumns: ["id", "org_id"]
          },
        ]
      }
      communities: {
        Row: {
          address_city: string | null
          address_country: string | null
          address_line1: string | null
          address_line2: string | null
          address_postal_code: string | null
          address_region: string | null
          created_at: string
          geography_notes: string | null
          id: string
          invoice_config: NonNullable<Json>
          invoice_prefix: string | null
          name: string
          org_id: string
          payment_last_configured_at: string | null
          payment_provider:
            Database["public"]["Enums"]["payment_provider_type"] | null
          payment_provider_config: Json | null
          payment_provider_secret_encrypted: string | null
        }
        ComputedFields: never
        Insert: {
          address_city?: string | null
          address_country?: string | null
          address_line1?: string | null
          address_line2?: string | null
          address_postal_code?: string | null
          address_region?: string | null
          created_at?: string
          geography_notes?: string | null
          id?: string
          invoice_config?: NonNullable<Json>
          invoice_prefix?: string | null
          name: string
          org_id: string
          payment_last_configured_at?: string | null
          payment_provider?:
            Database["public"]["Enums"]["payment_provider_type"] | null
          payment_provider_config?: Json | null
          payment_provider_secret_encrypted?: string | null
        }
        Update: {
          address_city?: string | null
          address_country?: string | null
          address_line1?: string | null
          address_line2?: string | null
          address_postal_code?: string | null
          address_region?: string | null
          created_at?: string
          geography_notes?: string | null
          id?: string
          invoice_config?: NonNullable<Json>
          invoice_prefix?: string | null
          name?: string
          org_id?: string
          payment_last_configured_at?: string | null
          payment_provider?:
            Database["public"]["Enums"]["payment_provider_type"] | null
          payment_provider_config?: Json | null
          payment_provider_secret_encrypted?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "communities_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      community_payment_overrides: {
        Row: {
          community_id: string
          created_at: string
          id: string
          merchant_account_id: string | null
          org_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          community_id: string
          created_at?: string
          id?: string
          merchant_account_id?: string | null
          org_id: string
          updated_at?: string
        }
        Update: {
          community_id?: string
          created_at?: string
          id?: string
          merchant_account_id?: string | null
          org_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_payment_overrides_community_id_fkey"
            columns: ["community_id"]
            isOneToOne: true
            referencedRelation: "communities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_payment_overrides_merchant_account_id_fkey"
            columns: ["merchant_account_id"]
            isOneToOne: false
            referencedRelation: "payment_merchant_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_payment_overrides_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      devices: {
        Row: {
          config: NonNullable<Json>
          created_at: string
          device_type: Database["public"]["Enums"]["device_type"]
          edge_id: string
          id: string
          name: string
          openems_component_id: string | null
        }
        ComputedFields: never
        Insert: {
          config?: NonNullable<Json>
          created_at?: string
          device_type: Database["public"]["Enums"]["device_type"]
          edge_id: string
          id?: string
          name: string
          openems_component_id?: string | null
        }
        Update: {
          config?: NonNullable<Json>
          created_at?: string
          device_type?: Database["public"]["Enums"]["device_type"]
          edge_id?: string
          id?: string
          name?: string
          openems_component_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "devices_edge_id_fkey"
            columns: ["edge_id"]
            isOneToOne: false
            referencedRelation: "edges"
            referencedColumns: ["id"]
          },
        ]
      }
      edges: {
        Row: {
          created_at: string
          id: string
          microgrid_id: string
          name: string
          openems_edge_id: string
          role: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          microgrid_id: string
          name: string
          openems_edge_id: string
          role?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          microgrid_id?: string
          name?: string
          openems_edge_id?: string
          role?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "edges_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
        ]
      }
      erpnext_connection_secrets: {
        Row: {
          org_id: string
          secret_encrypted: string
        }
        ComputedFields: never
        Insert: {
          org_id: string
          secret_encrypted: string
        }
        Update: {
          org_id?: string
          secret_encrypted?: string
        }
        Relationships: [
          {
            foreignKeyName: "erpnext_connection_secrets_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "erpnext_connections"
            referencedColumns: ["org_id"]
          },
        ]
      }
      erpnext_connections: {
        Row: {
          api_key: string
          base_url: string
          company: string
          created_at: string
          customers_mode: string
          cutover_date: string | null
          invoices_mode: string
          org_id: string
          updated_at: string
          updated_by: string | null
          verified_at: string | null
          verified_version: number | null
          version: number
        }
        ComputedFields: never
        Insert: {
          api_key: string
          base_url: string
          company: string
          created_at?: string
          customers_mode?: string
          cutover_date?: string | null
          invoices_mode?: string
          org_id: string
          updated_at?: string
          updated_by?: string | null
          verified_at?: string | null
          verified_version?: number | null
          version?: number
        }
        Update: {
          api_key?: string
          base_url?: string
          company?: string
          created_at?: string
          customers_mode?: string
          cutover_date?: string | null
          invoices_mode?: string
          org_id?: string
          updated_at?: string
          updated_by?: string | null
          verified_at?: string | null
          verified_version?: number | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "erpnext_connections_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      erpnext_mapping_cost_centers: {
        Row: {
          cost_center: string
          microgrid_id: string
          org_id: string
        }
        ComputedFields: never
        Insert: {
          cost_center: string
          microgrid_id: string
          org_id: string
        }
        Update: {
          cost_center?: string
          microgrid_id?: string
          org_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "erpnext_mapping_cost_centers_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "erpnext_mapping_cost_centers_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "erpnext_mappings"
            referencedColumns: ["org_id"]
          },
        ]
      }
      erpnext_mapping_history: {
        Row: {
          changed_at: string
          changed_by: string | null
          id: string
          org_id: string
          reason: string
          snapshot: NonNullable<Json>
          version: number
        }
        ComputedFields: never
        Insert: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          org_id: string
          reason: string
          snapshot: NonNullable<Json>
          version: number
        }
        Update: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          org_id?: string
          reason?: string
          snapshot?: NonNullable<Json>
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "erpnext_mapping_history_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      erpnext_mapping_tier_items: {
        Row: {
          item: string
          org_id: string
          tier: number
        }
        ComputedFields: never
        Insert: {
          item: string
          org_id: string
          tier: number
        }
        Update: {
          item?: string
          org_id?: string
          tier?: number
        }
        Relationships: [
          {
            foreignKeyName: "erpnext_mapping_tier_items_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "erpnext_mappings"
            referencedColumns: ["org_id"]
          },
        ]
      }
      erpnext_mappings: {
        Row: {
          created_at: string
          customer_contact: boolean
          customer_group: string | null
          energy_item: string
          income_account: string
          line_shape: string
          org_id: string
          receivable_account: string
          service_charge_item: string | null
          tax_account: string | null
          territory: string | null
          updated_at: string
          updated_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_contact?: boolean
          customer_group?: string | null
          energy_item: string
          income_account: string
          line_shape: string
          org_id: string
          receivable_account: string
          service_charge_item?: string | null
          tax_account?: string | null
          territory?: string | null
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          created_at?: string
          customer_contact?: boolean
          customer_group?: string | null
          energy_item?: string
          income_account?: string
          line_shape?: string
          org_id?: string
          receivable_account?: string
          service_charge_item?: string | null
          tax_account?: string | null
          territory?: string | null
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "erpnext_mappings_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "erpnext_connections"
            referencedColumns: ["org_id"]
          },
        ]
      }
      erpnext_postings: {
        Row: {
          attempt_count: number
          connection_version: number | null
          create_base_url: string | null
          create_company: string | null
          created_at: string
          customer_posting_id: string | null
          id: string
          kind: string
          last_error_code: string | null
          lease_expires_at: string | null
          mapping_version: number | null
          next_retry_at: string | null
          org_id: string
          posted_at: string | null
          posted_total: number | null
          remote_doctype: string | null
          remote_name: string | null
          retried_at: string | null
          retried_by: string | null
          run_id: string | null
          source_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          connection_version?: number | null
          create_base_url?: string | null
          create_company?: string | null
          created_at?: string
          customer_posting_id?: string | null
          id?: string
          kind: string
          last_error_code?: string | null
          lease_expires_at?: string | null
          mapping_version?: number | null
          next_retry_at?: string | null
          org_id: string
          posted_at?: string | null
          posted_total?: number | null
          remote_doctype?: string | null
          remote_name?: string | null
          retried_at?: string | null
          retried_by?: string | null
          run_id?: string | null
          source_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          attempt_count?: number
          connection_version?: number | null
          create_base_url?: string | null
          create_company?: string | null
          created_at?: string
          customer_posting_id?: string | null
          id?: string
          kind?: string
          last_error_code?: string | null
          lease_expires_at?: string | null
          mapping_version?: number | null
          next_retry_at?: string | null
          org_id?: string
          posted_at?: string | null
          posted_total?: number | null
          remote_doctype?: string | null
          remote_name?: string | null
          retried_at?: string | null
          retried_by?: string | null
          run_id?: string | null
          source_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "erpnext_postings_customer_posting_id_fkey"
            columns: ["customer_posting_id"]
            isOneToOne: false
            referencedRelation: "erpnext_postings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "erpnext_postings_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      erpnext_sync_state: {
        Row: {
          last_attempt_at: string
          last_code: string | null
          last_ok_at: string | null
          org_id: string
          scan_after_id: string | null
        }
        ComputedFields: never
        Insert: {
          last_attempt_at: string
          last_code?: string | null
          last_ok_at?: string | null
          org_id: string
          scan_after_id?: string | null
        }
        Update: {
          last_attempt_at?: string
          last_code?: string | null
          last_ok_at?: string | null
          org_id?: string
          scan_after_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "erpnext_sync_state_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "erpnext_connections"
            referencedColumns: ["org_id"]
          },
        ]
      }
      grid_tariffs: {
        Row: {
          bands: NonNullable<Json>
          created_at: string
          effective_from: string
          id: string
          microgrid_id: string
        }
        ComputedFields: never
        Insert: {
          bands: NonNullable<Json>
          created_at?: string
          effective_from: string
          id?: string
          microgrid_id: string
        }
        Update: {
          bands?: NonNullable<Json>
          created_at?: string
          effective_from?: string
          id?: string
          microgrid_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "grid_tariffs_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_counters: {
        Row: {
          community_id: string
          counter: number
          year: number
        }
        ComputedFields: never
        Insert: {
          community_id: string
          counter?: number
          year: number
        }
        Update: {
          community_id?: string
          counter?: number
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoice_counters_community_id_fkey"
            columns: ["community_id"]
            isOneToOne: false
            referencedRelation: "communities"
            referencedColumns: ["id"]
          },
        ]
      }
      meter_readings: {
        Row: {
          created_at: string
          device_id: string
          id: string
          read_at: string
          reading_kwh: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          id?: string
          read_at: string
          reading_kwh: number
        }
        Update: {
          created_at?: string
          device_id?: string
          id?: string
          read_at?: string
          reading_kwh?: number
        }
        Relationships: [
          {
            foreignKeyName: "meter_readings_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "meter_readings_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "microgrid_shared_devices"
            referencedColumns: ["id"]
          },
        ]
      }
      mgm_client_approvals: {
        Row: {
          authorization_id: string | null
          client_id: string
          created_at: string
          id: string
          used_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          authorization_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          used_at?: string | null
          user_id: string
        }
        Update: {
          authorization_id?: string | null
          client_id?: string
          created_at?: string
          id?: string
          used_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mgm_client_approvals_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "mgm_clients"
            referencedColumns: ["client_id"]
          },
        ]
      }
      mgm_clients: {
        Row: {
          client_id: string
          created_at: string
          kind: string
          label: string
        }
        ComputedFields: never
        Insert: {
          client_id: string
          created_at?: string
          kind: string
          label: string
        }
        Update: {
          client_id?: string
          created_at?: string
          kind?: string
          label?: string
        }
        Relationships: []
      }
      mgm_plugin_audit_log: {
        Row: {
          action: string
          actor_client_id: string | null
          actor_user_id: string | null
          created_at: string
          id: string
          new_enabled: boolean
          org_id: string
          plugin_name: string
          previous_enabled: boolean | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_client_id?: string | null
          actor_user_id?: string | null
          created_at?: string
          id?: string
          new_enabled: boolean
          org_id: string
          plugin_name: string
          previous_enabled?: boolean | null
        }
        Update: {
          action?: string
          actor_client_id?: string | null
          actor_user_id?: string | null
          created_at?: string
          id?: string
          new_enabled?: boolean
          org_id?: string
          plugin_name?: string
          previous_enabled?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "mgm_plugin_audit_log_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      mgm_plugins: {
        Row: {
          created_at: string
          enabled: boolean
          id: string
          org_id: string
          plugin_name: string
          updated_at: string
          version: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          enabled?: boolean
          id?: string
          org_id: string
          plugin_name: string
          updated_at?: string
          version: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          id?: string
          org_id?: string
          plugin_name?: string
          updated_at?: string
          version?: string
        }
        Relationships: [
          {
            foreignKeyName: "mgm_plugins_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      mgm_worker_events: {
        Row: {
          action: string
          actor_user_id: string | null
          at: string
          id: string
          paused_until: string | null
          worker_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_user_id?: string | null
          at?: string
          id?: string
          paused_until?: string | null
          worker_id: string
        }
        Update: {
          action?: string
          actor_user_id?: string | null
          at?: string
          id?: string
          paused_until?: string | null
          worker_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mgm_worker_events_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "mgm_workers"
            referencedColumns: ["id"]
          },
        ]
      }
      mgm_worker_runs: {
        Row: {
          counts: Json | null
          ended_at: string | null
          error_code: string | null
          id: string
          lease_expires_at: string | null
          outcome: string | null
          started_at: string
          worker_id: string
        }
        ComputedFields: never
        Insert: {
          counts?: Json | null
          ended_at?: string | null
          error_code?: string | null
          id?: string
          lease_expires_at?: string | null
          outcome?: string | null
          started_at?: string
          worker_id: string
        }
        Update: {
          counts?: Json | null
          ended_at?: string | null
          error_code?: string | null
          id?: string
          lease_expires_at?: string | null
          outcome?: string | null
          started_at?: string
          worker_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mgm_worker_runs_worker_id_fkey"
            columns: ["worker_id"]
            isOneToOne: false
            referencedRelation: "mgm_workers"
            referencedColumns: ["id"]
          },
        ]
      }
      mgm_workers: {
        Row: {
          created_at: string
          created_by: string | null
          cron_settled_runid: number
          ended_at: string | null
          ended_by: string | null
          failures_in_a_row: number
          id: string
          job: string
          label: string
          org_id: string | null
          paused_at: string | null
          paused_by: string | null
          paused_until: string | null
          scope_type: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          cron_settled_runid?: number
          ended_at?: string | null
          ended_by?: string | null
          failures_in_a_row?: number
          id?: string
          job: string
          label: string
          org_id?: string | null
          paused_at?: string | null
          paused_by?: string | null
          paused_until?: string | null
          scope_type: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          cron_settled_runid?: number
          ended_at?: string | null
          ended_by?: string | null
          failures_in_a_row?: number
          id?: string
          job?: string
          label?: string
          org_id?: string | null
          paused_at?: string | null
          paused_by?: string | null
          paused_until?: string | null
          scope_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "mgm_workers_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      microgrid_savings_settings: {
        Row: {
          arbitrage_from: string | null
          microgrid_id: string
          round_trip_efficiency: number
          solar_savings_from: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          arbitrage_from?: string | null
          microgrid_id: string
          round_trip_efficiency?: number
          solar_savings_from?: string | null
          updated_at?: string
        }
        Update: {
          arbitrage_from?: string | null
          microgrid_id?: string
          round_trip_efficiency?: number
          solar_savings_from?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "microgrid_savings_settings_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: true
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
        ]
      }
      microgrids: {
        Row: {
          address_city: string | null
          address_country: string | null
          address_line1: string | null
          address_line2: string | null
          address_postal_code: string | null
          address_region: string | null
          community_id: string
          created_at: string
          created_by: string | null
          currency: string
          ems_aws_access_key_id: string | null
          ems_aws_region: string | null
          ems_aws_secret_access_key_encrypted: string | null
          ems_backend_url: string | null
          ems_basic_auth_password_encrypted: string | null
          ems_basic_auth_username: string | null
          ems_bearer_token_encrypted: string | null
          ems_keycloak_client_id: string | null
          ems_keycloak_client_secret_encrypted: string | null
          ems_keycloak_token_url: string | null
          ems_known_edge_ids: string[]
          ems_last_discover_at: string | null
          ems_last_discover_count: number | null
          ems_last_discover_error: string | null
          ems_last_discover_status: string | null
          ems_type: Database["public"]["Enums"]["microgrid_ems_type"] | null
          id: string
          lat: number | null
          lng: number | null
          name: string
          timezone: string
        }
        ComputedFields: never
        Insert: {
          address_city?: string | null
          address_country?: string | null
          address_line1?: string | null
          address_line2?: string | null
          address_postal_code?: string | null
          address_region?: string | null
          community_id: string
          created_at?: string
          created_by?: string | null
          currency?: string
          ems_aws_access_key_id?: string | null
          ems_aws_region?: string | null
          ems_aws_secret_access_key_encrypted?: string | null
          ems_backend_url?: string | null
          ems_basic_auth_password_encrypted?: string | null
          ems_basic_auth_username?: string | null
          ems_bearer_token_encrypted?: string | null
          ems_keycloak_client_id?: string | null
          ems_keycloak_client_secret_encrypted?: string | null
          ems_keycloak_token_url?: string | null
          ems_known_edge_ids?: string[]
          ems_last_discover_at?: string | null
          ems_last_discover_count?: number | null
          ems_last_discover_error?: string | null
          ems_last_discover_status?: string | null
          ems_type?: Database["public"]["Enums"]["microgrid_ems_type"] | null
          id?: string
          lat?: number | null
          lng?: number | null
          name: string
          timezone?: string
        }
        Update: {
          address_city?: string | null
          address_country?: string | null
          address_line1?: string | null
          address_line2?: string | null
          address_postal_code?: string | null
          address_region?: string | null
          community_id?: string
          created_at?: string
          created_by?: string | null
          currency?: string
          ems_aws_access_key_id?: string | null
          ems_aws_region?: string | null
          ems_aws_secret_access_key_encrypted?: string | null
          ems_backend_url?: string | null
          ems_basic_auth_password_encrypted?: string | null
          ems_basic_auth_username?: string | null
          ems_bearer_token_encrypted?: string | null
          ems_keycloak_client_id?: string | null
          ems_keycloak_client_secret_encrypted?: string | null
          ems_keycloak_token_url?: string | null
          ems_known_edge_ids?: string[]
          ems_last_discover_at?: string | null
          ems_last_discover_count?: number | null
          ems_last_discover_error?: string | null
          ems_last_discover_status?: string | null
          ems_type?: Database["public"]["Enums"]["microgrid_ems_type"] | null
          id?: string
          lat?: number | null
          lng?: number | null
          name?: string
          timezone?: string
        }
        Relationships: [
          {
            foreignKeyName: "microgrids_community_id_fkey"
            columns: ["community_id"]
            isOneToOne: false
            referencedRelation: "communities"
            referencedColumns: ["id"]
          },
        ]
      }
      monitoring_detector_state: {
        Row: {
          detector: string
          id: string
          last_attempt_at: string
          last_evaluated_at: string
          last_reading_at: string | null
          last_usable_at: string | null
          microgrid_id: string
          open_depth: number | null
          open_opened_at: string | null
          open_severity: string | null
          open_since: string | null
          resolved_at: string | null
          run_count: number | null
          run_depth: number | null
          run_since: string | null
          run_toward: string | null
          subject_device_id: string | null
          subject_edge_id: string | null
        }
        ComputedFields: never
        Insert: {
          detector: string
          id?: string
          last_attempt_at: string
          last_evaluated_at: string
          last_reading_at?: string | null
          last_usable_at?: string | null
          microgrid_id: string
          open_depth?: number | null
          open_opened_at?: string | null
          open_severity?: string | null
          open_since?: string | null
          resolved_at?: string | null
          run_count?: number | null
          run_depth?: number | null
          run_since?: string | null
          run_toward?: string | null
          subject_device_id?: string | null
          subject_edge_id?: string | null
        }
        Update: {
          detector?: string
          id?: string
          last_attempt_at?: string
          last_evaluated_at?: string
          last_reading_at?: string | null
          last_usable_at?: string | null
          microgrid_id?: string
          open_depth?: number | null
          open_opened_at?: string | null
          open_severity?: string | null
          open_since?: string | null
          resolved_at?: string | null
          run_count?: number | null
          run_depth?: number | null
          run_since?: string | null
          run_toward?: string | null
          subject_device_id?: string | null
          subject_edge_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "monitoring_detector_state_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "monitoring_detector_state_subject_device_id_fkey"
            columns: ["subject_device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "monitoring_detector_state_subject_device_id_fkey"
            columns: ["subject_device_id"]
            isOneToOne: false
            referencedRelation: "microgrid_shared_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "monitoring_detector_state_subject_edge_id_fkey"
            columns: ["subject_edge_id"]
            isOneToOne: false
            referencedRelation: "edges"
            referencedColumns: ["id"]
          },
        ]
      }
      monitoring_incidents: {
        Row: {
          detector: string
          escalated_at: string | null
          facts: NonNullable<Json>
          id: string
          microgrid_id: string
          opened_at: string
          org_id: string
          resolution: string | null
          resolved_at: string | null
          severity: string
          started_at: string
          subject_device_id: string | null
          subject_edge_id: string | null
        }
        ComputedFields: never
        Insert: {
          detector: string
          escalated_at?: string | null
          facts: NonNullable<Json>
          id?: string
          microgrid_id: string
          opened_at: string
          org_id: string
          resolution?: string | null
          resolved_at?: string | null
          severity: string
          started_at: string
          subject_device_id?: string | null
          subject_edge_id?: string | null
        }
        Update: {
          detector?: string
          escalated_at?: string | null
          facts?: NonNullable<Json>
          id?: string
          microgrid_id?: string
          opened_at?: string
          org_id?: string
          resolution?: string | null
          resolved_at?: string | null
          severity?: string
          started_at?: string
          subject_device_id?: string | null
          subject_edge_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "monitoring_incidents_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "monitoring_incidents_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "monitoring_incidents_subject_device_id_fkey"
            columns: ["subject_device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "monitoring_incidents_subject_device_id_fkey"
            columns: ["subject_device_id"]
            isOneToOne: false
            referencedRelation: "microgrid_shared_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "monitoring_incidents_subject_edge_id_fkey"
            columns: ["subject_edge_id"]
            isOneToOne: false
            referencedRelation: "edges"
            referencedColumns: ["id"]
          },
        ]
      }
      monitoring_microgrid_attempts: {
        Row: {
          last_attempt_at: string
          microgrid_id: string
        }
        ComputedFields: never
        Insert: {
          last_attempt_at: string
          microgrid_id: string
        }
        Update: {
          last_attempt_at?: string
          microgrid_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "monitoring_microgrid_attempts_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: true
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
        ]
      }
      monitoring_rules: {
        Row: {
          created_at: string
          detector: string
          enabled: boolean
          id: string
          microgrid_id: string
          params: NonNullable<Json>
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          detector: string
          enabled: boolean
          id?: string
          microgrid_id: string
          params: NonNullable<Json>
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          detector?: string
          enabled?: boolean
          id?: string
          microgrid_id?: string
          params?: NonNullable<Json>
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "monitoring_rules_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
        ]
      }
      notifying_deliveries: {
        Row: {
          attempt_count: number
          channel: string
          created_at: string
          id: string
          last_error_code: string | null
          lease_expires_at: string | null
          next_retry_at: string
          notice_id: string
          org_id: string
          settled_at: string | null
          status: string
          subscription_id: string | null
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          channel: string
          created_at?: string
          id?: string
          last_error_code?: string | null
          lease_expires_at?: string | null
          next_retry_at?: string
          notice_id: string
          org_id: string
          settled_at?: string | null
          status?: string
          subscription_id?: string | null
        }
        Update: {
          attempt_count?: number
          channel?: string
          created_at?: string
          id?: string
          last_error_code?: string | null
          lease_expires_at?: string | null
          next_retry_at?: string
          notice_id?: string
          org_id?: string
          settled_at?: string | null
          status?: string
          subscription_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "notifying_deliveries_notice_fk"
            columns: ["notice_id", "org_id"]
            isOneToOne: false
            referencedRelation: "notifying_notices"
            referencedColumns: ["id", "org_id"]
          },
          {
            foreignKeyName: "notifying_deliveries_subscription_fk"
            columns: ["subscription_id", "org_id", "channel"]
            isOneToOne: false
            referencedRelation: "notifying_subscriptions"
            referencedColumns: ["id", "org_id", "channel"]
          },
        ]
      }
      notifying_notices: {
        Row: {
          created_at: string
          dedupe_key: string
          event: string
          facts: NonNullable<Json>
          id: string
          labels: NonNullable<Json>
          org_id: string
          severity: string
          source_id: string
          topic: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          dedupe_key: string
          event: string
          facts: NonNullable<Json>
          id?: string
          labels: NonNullable<Json>
          org_id: string
          severity: string
          source_id: string
          topic: string
        }
        Update: {
          created_at?: string
          dedupe_key?: string
          event?: string
          facts?: NonNullable<Json>
          id?: string
          labels?: NonNullable<Json>
          org_id?: string
          severity?: string
          source_id?: string
          topic?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifying_notices_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      notifying_subscriptions: {
        Row: {
          channel: string
          created_at: string
          id: string
          minimum_severity: string
          org_id: string
          topic: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          channel: string
          created_at?: string
          id?: string
          minimum_severity: string
          org_id: string
          topic: string
          updated_at?: string
          user_id: string
        }
        Update: {
          channel?: string
          created_at?: string
          id?: string
          minimum_severity?: string
          org_id?: string
          topic?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifying_subscriptions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      notifying_test_sends: {
        Row: {
          day: string
          sends: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          day: string
          sends: number
          user_id: string
        }
        Update: {
          day?: string
          sends?: number
          user_id?: string
        }
        Relationships: []
      }
      operation_agent_runs: {
        Row: {
          cost_micro: number
          ended_at: string | null
          harness_id: string
          harness_version: string
          id: string
          input_tokens: number
          latency_ms: number
          microgrid_id: string
          model_config_id: string
          operation_id: string
          org_id: string
          output_tokens: number
          started_at: string
          started_by: string | null
          status: Database["public"]["Enums"]["operation_agent_run_status"]
          steps: number
          tool_calls: number
          trace: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          cost_micro?: number
          ended_at?: string | null
          harness_id: string
          harness_version: string
          id?: string
          input_tokens?: number
          latency_ms?: number
          microgrid_id: string
          model_config_id: string
          operation_id: string
          org_id: string
          output_tokens?: number
          started_at?: string
          started_by?: string | null
          status?: Database["public"]["Enums"]["operation_agent_run_status"]
          steps?: number
          tool_calls?: number
          trace?: NonNullable<Json>
        }
        Update: {
          cost_micro?: number
          ended_at?: string | null
          harness_id?: string
          harness_version?: string
          id?: string
          input_tokens?: number
          latency_ms?: number
          microgrid_id?: string
          model_config_id?: string
          operation_id?: string
          org_id?: string
          output_tokens?: number
          started_at?: string
          started_by?: string | null
          status?: Database["public"]["Enums"]["operation_agent_run_status"]
          steps?: number
          tool_calls?: number
          trace?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "operation_agent_runs_operation_fk"
            columns: ["operation_id", "microgrid_id", "org_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id", "microgrid_id", "org_id"]
          },
        ]
      }
      operation_evidence: {
        Row: {
          attempt_key: string
          captured_at: string
          captured_by: string | null
          content: NonNullable<Json>
          id: string
          microgrid_id: string
          operation_id: string
          org_id: string
          outcome: Database["public"]["Enums"]["operation_evidence_outcome"]
          schema_name: string
          size: number
        }
        ComputedFields: never
        Insert: {
          attempt_key: string
          captured_at?: string
          captured_by?: string | null
          content: NonNullable<Json>
          id?: string
          microgrid_id: string
          operation_id: string
          org_id: string
          outcome: Database["public"]["Enums"]["operation_evidence_outcome"]
          schema_name: string
          size: number
        }
        Update: {
          attempt_key?: string
          captured_at?: string
          captured_by?: string | null
          content?: NonNullable<Json>
          id?: string
          microgrid_id?: string
          operation_id?: string
          org_id?: string
          outcome?: Database["public"]["Enums"]["operation_evidence_outcome"]
          schema_name?: string
          size?: number
        }
        Relationships: [
          {
            foreignKeyName: "operation_evidence_operation_fk"
            columns: ["operation_id", "microgrid_id", "org_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["id", "microgrid_id", "org_id"]
          },
        ]
      }
      operations: {
        Row: {
          created_at: string
          created_by: string | null
          ended_at: string | null
          ended_by: string | null
          failure_code:
            Database["public"]["Enums"]["operation_failure_code"] | null
          id: string
          microgrid_id: string
          org_id: string
          result: Json | null
          result_size: number | null
          status: Database["public"]["Enums"]["operation_status"]
          window_date: string
          window_tz: string
          window_zone: Database["public"]["Enums"]["operation_window_zone"]
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          ended_at?: string | null
          ended_by?: string | null
          failure_code?:
            Database["public"]["Enums"]["operation_failure_code"] | null
          id?: string
          microgrid_id: string
          org_id: string
          result?: Json | null
          result_size?: number | null
          status?: Database["public"]["Enums"]["operation_status"]
          window_date: string
          window_tz: string
          window_zone: Database["public"]["Enums"]["operation_window_zone"]
        }
        Update: {
          created_at?: string
          created_by?: string | null
          ended_at?: string | null
          ended_by?: string | null
          failure_code?:
            Database["public"]["Enums"]["operation_failure_code"] | null
          id?: string
          microgrid_id?: string
          org_id?: string
          result?: Json | null
          result_size?: number | null
          status?: Database["public"]["Enums"]["operation_status"]
          window_date?: string
          window_tz?: string
          window_zone?: Database["public"]["Enums"]["operation_window_zone"]
        }
        Relationships: [
          {
            foreignKeyName: "operations_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operations_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_email_senders: {
        Row: {
          created_at: string
          from_address: string
          from_name: string | null
          host: string
          last_test_message: string | null
          last_test_status: string | null
          last_tested_at: string | null
          org_id: string
          password_encrypted: string
          port: number
          reply_to: string | null
          updated_at: string
          username: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          from_address: string
          from_name?: string | null
          host: string
          last_test_message?: string | null
          last_test_status?: string | null
          last_tested_at?: string | null
          org_id: string
          password_encrypted: string
          port: number
          reply_to?: string | null
          updated_at?: string
          username: string
          version?: number
        }
        Update: {
          created_at?: string
          from_address?: string
          from_name?: string | null
          host?: string
          last_test_message?: string | null
          last_test_status?: string | null
          last_tested_at?: string | null
          org_id?: string
          password_encrypted?: string
          port?: number
          reply_to?: string | null
          updated_at?: string
          username?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "organization_email_senders_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: true
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          address_city: string | null
          address_country: string | null
          address_line1: string | null
          address_line2: string | null
          address_postal_code: string | null
          address_region: string | null
          created_at: string
          id: string
          name: string
        }
        ComputedFields: never
        Insert: {
          address_city?: string | null
          address_country?: string | null
          address_line1?: string | null
          address_line2?: string | null
          address_postal_code?: string | null
          address_region?: string | null
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          address_city?: string | null
          address_country?: string | null
          address_line1?: string | null
          address_line2?: string | null
          address_postal_code?: string | null
          address_region?: string | null
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      payment_attempts: {
        Row: {
          amount: number
          bill_revision_total: number
          bill_revision_updated_at: string | null
          checkout_url: string | null
          community_id: string | null
          created_at: string
          currency: string
          failure_code: string | null
          failure_message: string | null
          id: string
          line_item_id: string
          merchant_account_id: string | null
          merchant_account_version: number
          merchant_reference: string
          org_id: string
          provider: string
          provider_tracking_id: string | null
          resolve_notes: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          bill_revision_total?: number
          bill_revision_updated_at?: string | null
          checkout_url?: string | null
          community_id?: string | null
          created_at?: string
          currency?: string
          failure_code?: string | null
          failure_message?: string | null
          id?: string
          line_item_id: string
          merchant_account_id?: string | null
          merchant_account_version?: number
          merchant_reference: string
          org_id: string
          provider?: string
          provider_tracking_id?: string | null
          resolve_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          bill_revision_total?: number
          bill_revision_updated_at?: string | null
          checkout_url?: string | null
          community_id?: string | null
          created_at?: string
          currency?: string
          failure_code?: string | null
          failure_message?: string | null
          id?: string
          line_item_id?: string
          merchant_account_id?: string | null
          merchant_account_version?: number
          merchant_reference?: string
          org_id?: string
          provider?: string
          provider_tracking_id?: string | null
          resolve_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_attempts_community_id_fkey"
            columns: ["community_id"]
            isOneToOne: false
            referencedRelation: "communities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_attempts_line_item_id_fkey"
            columns: ["line_item_id"]
            isOneToOne: false
            referencedRelation: "billing_line_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_attempts_merchant_account_id_fkey"
            columns: ["merchant_account_id"]
            isOneToOne: false
            referencedRelation: "payment_merchant_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_attempts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_events: {
        Row: {
          actor_client_id: string | null
          actor_kind: string
          actor_ref: string | null
          actor_user_id: string | null
          at: string
          from_status:
            | Database["public"]["Enums"]["billing_line_item_payment_status"]
            | null
          id: string
          line_item_id: string
          raw_payload: Json | null
          source: string
          to_status: Database["public"]["Enums"]["billing_line_item_payment_status"]
        }
        ComputedFields: never
        Insert: {
          actor_client_id?: string | null
          actor_kind?: string
          actor_ref?: string | null
          actor_user_id?: string | null
          at?: string
          from_status?:
            | Database["public"]["Enums"]["billing_line_item_payment_status"]
            | null
          id?: string
          line_item_id: string
          raw_payload?: Json | null
          source: string
          to_status: Database["public"]["Enums"]["billing_line_item_payment_status"]
        }
        Update: {
          actor_client_id?: string | null
          actor_kind?: string
          actor_ref?: string | null
          actor_user_id?: string | null
          at?: string
          from_status?:
            | Database["public"]["Enums"]["billing_line_item_payment_status"]
            | null
          id?: string
          line_item_id?: string
          raw_payload?: Json | null
          source?: string
          to_status?: Database["public"]["Enums"]["billing_line_item_payment_status"]
        }
        Relationships: [
          {
            foreignKeyName: "payment_events_line_item_id_fkey"
            columns: ["line_item_id"]
            isOneToOne: false
            referencedRelation: "billing_line_items"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_merchant_accounts: {
        Row: {
          base_url: string
          consumer_key: string
          created_at: string
          disabled: boolean
          display_name: string
          id: string
          ipn_id: string | null
          ipn_url: string | null
          is_default: boolean
          last_test_message: string | null
          last_test_status: string | null
          last_tested_at: string | null
          org_id: string
          provider: string
          sandbox: boolean
          secret_encrypted: string | null
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          base_url?: string
          consumer_key?: string
          created_at?: string
          disabled?: boolean
          display_name?: string
          id?: string
          ipn_id?: string | null
          ipn_url?: string | null
          is_default?: boolean
          last_test_message?: string | null
          last_test_status?: string | null
          last_tested_at?: string | null
          org_id: string
          provider?: string
          sandbox?: boolean
          secret_encrypted?: string | null
          updated_at?: string
          version?: number
        }
        Update: {
          base_url?: string
          consumer_key?: string
          created_at?: string
          disabled?: boolean
          display_name?: string
          id?: string
          ipn_id?: string | null
          ipn_url?: string | null
          is_default?: boolean
          last_test_message?: string | null
          last_test_status?: string | null
          last_tested_at?: string | null
          org_id?: string
          provider?: string
          sandbox?: boolean
          secret_encrypted?: string | null
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "payment_merchant_accounts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_merchant_versions: {
        Row: {
          account_id: string
          configuration: NonNullable<Json>
          created_at: string
          org_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          account_id: string
          configuration: NonNullable<Json>
          created_at?: string
          org_id: string
          version: number
        }
        Update: {
          account_id?: string
          configuration?: NonNullable<Json>
          created_at?: string
          org_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "payment_merchant_versions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "payment_merchant_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_merchant_versions_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_notifications: {
        Row: {
          attempt_count: number
          created_at: string
          id: string
          last_error: string | null
          merchant_reference: string
          next_retry_at: string
          org_id: string | null
          processed_attempt_id: string | null
          provider: string
          raw_payload: NonNullable<Json>
          status: string
          tracking_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          created_at?: string
          id?: string
          last_error?: string | null
          merchant_reference: string
          next_retry_at?: string
          org_id?: string | null
          processed_attempt_id?: string | null
          provider?: string
          raw_payload?: NonNullable<Json>
          status?: string
          tracking_id: string
          updated_at?: string
        }
        Update: {
          attempt_count?: number
          created_at?: string
          id?: string
          last_error?: string | null
          merchant_reference?: string
          next_retry_at?: string
          org_id?: string | null
          processed_attempt_id?: string | null
          provider?: string
          raw_payload?: NonNullable<Json>
          status?: string
          tracking_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_notifications_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_notifications_processed_attempt_id_fkey"
            columns: ["processed_attempt_id"]
            isOneToOne: false
            referencedRelation: "payment_attempts"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_receipts: {
        Row: {
          amount: number
          attempt_id: string
          confirmation_code: string | null
          created_at: string
          currency: string
          id: string
          org_id: string
          payment_method: string | null
          provider: string
          provider_status: string
          provider_tracking_id: string | null
          raw_payload: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          amount: number
          attempt_id: string
          confirmation_code?: string | null
          created_at?: string
          currency?: string
          id?: string
          org_id: string
          payment_method?: string | null
          provider?: string
          provider_status: string
          provider_tracking_id?: string | null
          raw_payload?: NonNullable<Json>
        }
        Update: {
          amount?: number
          attempt_id?: string
          confirmation_code?: string | null
          created_at?: string
          currency?: string
          id?: string
          org_id?: string
          payment_method?: string | null
          provider?: string
          provider_status?: string
          provider_tracking_id?: string | null
          raw_payload?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "payment_receipts_attempt_id_fkey"
            columns: ["attempt_id"]
            isOneToOne: false
            referencedRelation: "payment_attempts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_receipts_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_import_batches: {
        Row: {
          applied_at: string | null
          billing_period_id: string
          conflict_count: number
          created_at: string
          duplicate_source_row_count: number
          id: string
          initiated_by: string | null
          inserted_reading_count: number
          is_baseline: boolean
          reading_count: number
          source_label: string
          status: string
          tenant_count: number
          unchanged_reading_count: number
        }
        ComputedFields: never
        Insert: {
          applied_at?: string | null
          billing_period_id: string
          conflict_count?: number
          created_at?: string
          duplicate_source_row_count?: number
          id?: string
          initiated_by?: string | null
          inserted_reading_count?: number
          is_baseline?: boolean
          reading_count?: number
          source_label: string
          status?: string
          tenant_count?: number
          unchanged_reading_count?: number
        }
        Update: {
          applied_at?: string | null
          billing_period_id?: string
          conflict_count?: number
          created_at?: string
          duplicate_source_row_count?: number
          id?: string
          initiated_by?: string | null
          inserted_reading_count?: number
          is_baseline?: boolean
          reading_count?: number
          source_label?: string
          status?: string
          tenant_count?: number
          unchanged_reading_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "pilot_import_batches_billing_period_id_fkey"
            columns: ["billing_period_id"]
            isOneToOne: false
            referencedRelation: "billing_periods"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_schedules: {
        Row: {
          created_at: string
          id: string
          microgrid_id: string
          service_charge: number
          service_charge_description: string | null
          tax_rate: number
          tiers: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          microgrid_id: string
          service_charge?: number
          service_charge_description?: string | null
          tax_rate?: number
          tiers?: NonNullable<Json>
        }
        Update: {
          created_at?: string
          id?: string
          microgrid_id?: string
          service_charge?: number
          service_charge_description?: string | null
          tax_rate?: number
          tiers?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "rate_schedules_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
        ]
      }
      staff_access_accounts: {
        Row: {
          first_recorded_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          first_recorded_at?: string
          user_id: string
        }
        Update: {
          first_recorded_at?: string
          user_id?: string
        }
        Relationships: []
      }
      tenant_access_accounts: {
        Row: {
          first_granted_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          first_granted_at?: string
          user_id: string
        }
        Update: {
          first_granted_at?: string
          user_id?: string
        }
        Relationships: []
      }
      tenant_access_notices: {
        Row: {
          created_at: string
          id: number
          org_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: never
          org_id: string
        }
        Update: {
          created_at?: string
          id?: never
          org_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_access_notices_org_id_fkey"
            columns: ["org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_devices: {
        Row: {
          created_at: string
          device_id: string
          effective_from: string
          effective_to: string | null
          id: string
          role: Database["public"]["Enums"]["tenant_device_role"]
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          role: Database["public"]["Enums"]["tenant_device_role"]
          tenant_id: string
        }
        Update: {
          created_at?: string
          device_id?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          role?: Database["public"]["Enums"]["tenant_device_role"]
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_devices_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_devices_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "microgrid_shared_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_devices_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          account_number: string | null
          address_city: string | null
          address_country: string | null
          address_line1: string | null
          address_line2: string | null
          address_postal_code: string | null
          address_region: string | null
          created_at: string
          customer_type: string
          display_name: string
          geography_notes: string | null
          id: string
          meter_serial: string | null
          meter_type: string
          microgrid_id: string
          primary_email: string | null
          primary_phone: string
          tax_id: string | null
          unit_label: string | null
        }
        ComputedFields: never
        Insert: {
          account_number?: string | null
          address_city?: string | null
          address_country?: string | null
          address_line1?: string | null
          address_line2?: string | null
          address_postal_code?: string | null
          address_region?: string | null
          created_at?: string
          customer_type?: string
          display_name: string
          geography_notes?: string | null
          id?: string
          meter_serial?: string | null
          meter_type?: string
          microgrid_id: string
          primary_email?: string | null
          primary_phone: string
          tax_id?: string | null
          unit_label?: string | null
        }
        Update: {
          account_number?: string | null
          address_city?: string | null
          address_country?: string | null
          address_line1?: string | null
          address_line2?: string | null
          address_postal_code?: string | null
          address_region?: string | null
          created_at?: string
          customer_type?: string
          display_name?: string
          geography_notes?: string | null
          id?: string
          meter_serial?: string | null
          meter_type?: string
          microgrid_id?: string
          primary_email?: string | null
          primary_phone?: string
          tax_id?: string | null
          unit_label?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenants_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
        ]
      }
      user_profiles: {
        Row: {
          created_at: string
          first_name: string | null
          last_name: string | null
          phone: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          first_name?: string | null
          last_name?: string | null
          phone?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          first_name?: string | null
          last_name?: string | null
          phone?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["user_role"]
          scope_id: string | null
          scope_microgrid_id: string | null
          scope_org_id: string | null
          scope_tenant_id: string | null
          scope_type: Database["public"]["Enums"]["role_scope_type"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["user_role"]
          scope_id?: string | null
          scope_microgrid_id?: never
          scope_org_id?: never
          scope_tenant_id?: never
          scope_type: Database["public"]["Enums"]["role_scope_type"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["user_role"]
          scope_id?: string | null
          scope_microgrid_id?: never
          scope_org_id?: never
          scope_tenant_id?: never
          scope_type?: Database["public"]["Enums"]["role_scope_type"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_roles_scope_microgrid_fkey"
            columns: ["scope_microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_roles_scope_org_fkey"
            columns: ["scope_org_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_roles_scope_tenant_fkey"
            columns: ["scope_tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      microgrid_recent_activity: {
        Row: {
          description: string | null
          kind: string | null
          microgrid_id: string | null
          timestamp: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      microgrid_shared_devices: {
        Row: {
          config: NonNullable<Json>
          created_at: string
          device_type: Database["public"]["Enums"]["device_type"]
          edge_id: string
          id: string
          microgrid_id: string
          name: string
          openems_component_id: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "devices_edge_id_fkey"
            columns: ["edge_id"]
            isOneToOne: false
            referencedRelation: "edges"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "edges_microgrid_id_fkey"
            columns: ["microgrid_id"]
            isOneToOne: false
            referencedRelation: "microgrids"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      agent_can_read_device: { Args: { _device_id: string }; Returns: boolean }
      fn_apply_payment_event: {
        Args: {
          _actor_kind?: string
          _actor_ref?: string
          _actor_user_id: string
          _line_item_id: string
          _raw_payload: Json
          _source: string
          _to_status: Database["public"]["Enums"]["billing_line_item_payment_status"]
        }
        Returns: {
          billing_period_id: string
          created_at: string
          device_id: string | null
          end_kwh: number | null
          entered_at: string | null
          entered_by_user_id: string | null
          id: string
          invoice_number: string | null
          issue_date: string | null
          manual_reason: string | null
          net_amount: number | null
          paid_at: string | null
          paid_by_user_id: string | null
          payment_failed_at: string | null
          payment_notes: string | null
          payment_refunded_at: string | null
          payment_status: Database["public"]["Enums"]["billing_line_item_payment_status"]
          pesapal_order_id: string | null
          pesapal_redirect_url: string | null
          reading_source: Database["public"]["Enums"]["billing_line_item_reading_source"]
          service_charge_amount: number | null
          short_slug: string | null
          start_kwh: number | null
          synthetic: boolean
          tax_amount: number | null
          tax_rate: number | null
          tenant_id: string
          tier_breakdown: NonNullable<Json>
          total_amount: number
          updated_at: string
          usage_kwh: number | null
        }
        SetofOptions: {
          from: "*"
          to: "billing_line_items"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_auth_access_token_hook: { Args: { event: Json }; Returns: Json }
      fn_auth_account_by_email: { Args: { _email: string }; Returns: string }
      fn_auth_claim_sign_in_request: {
        Args: { _email_hash: string; _ip_hash: string }
        Returns: number
      }
      fn_auth_sign_in_target: { Args: { _email: string }; Returns: string }
      fn_billing_line_item_issue: {
        Args: { _line_item_id: string; _require_number?: boolean }
        Returns: {
          invoice_number: string
          issue_date: string
        }[]
      }
      fn_billing_period_close_review: {
        Args: { _period_id: string }
        Returns: Json
      }
      fn_change_user_role: {
        Args: {
          p_role: Database["public"]["Enums"]["user_role"]
          p_scope_id?: string
          p_scope_type?: Database["public"]["Enums"]["role_scope_type"]
          p_user_id: string
        }
        Returns: undefined
      }
      fn_client_app_end_for_tenant_access: {
        Args: { _access_id: string; _client_id: string; _tenant_id: string }
        Returns: {
          consent_revoked: boolean
          outcome: string
          sessions_ended: number
        }[]
      }
      fn_client_app_end_for_user: {
        Args: { _client_id: string; _user_id: string }
        Returns: {
          consent_revoked: boolean
          outcome: string
          sessions_ended: number
        }[]
      }
      fn_client_app_staff_target: {
        Args: { _user_id: string }
        Returns: boolean
      }
      fn_client_app_tenant_only: {
        Args: { _user_id: string }
        Returns: boolean
      }
      fn_client_approval_record: {
        Args: { _authorization_id: string; _user_id: string }
        Returns: {
          client_id: string
          kind: string
          label: string
          outcome: string
          recorded_now: boolean
        }[]
      }
      fn_client_authorization_read: {
        Args: { _authorization_id: string; _user_id: string }
        Returns: {
          client_id: string
          kind: string
          label: string
          outcome: string
        }[]
      }
      fn_client_grants_list: {
        Args: Record<PropertyKey, never>
        Returns: {
          client_id: string
          granted_at: string
          kind: string
          label: string
          sessions: number
        }[]
      }
      fn_client_grants_of_tenant: {
        Args: { _tenant_id: string }
        Returns: {
          access_id: string
          client_id: string
          granted_at: string
          kind: string
          label: string
          sessions: number
        }[]
      }
      fn_client_grants_visible: {
        Args: Record<PropertyKey, never>
        Returns: {
          client_id: string
          granted_at: string
          kind: string
          label: string
          sessions: number
          user_id: string
        }[]
      }
      fn_client_sessions_end: {
        Args: { _client_id: string; _session_id?: string; _user_id: string }
        Returns: {
          consent_revoked: boolean
          outcome: string
          sessions_ended: number
        }[]
      }
      fn_close_billing_period: {
        Args: { _acknowledged: string[]; _digest: string; _period_id: string }
        Returns: {
          closed_at: string | null
          created_at: string
          end_date: string
          id: string
          microgrid_id: string
          rate_schedule_id: string | null
          start_date: string
          status: Database["public"]["Enums"]["billing_period_status"]
          timezone: string
        }[]
        SetofOptions: {
          from: "*"
          to: "billing_periods"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      fn_create_billing_period: {
        Args: { _end_date: string; _microgrid_id: string; _start_date: string }
        Returns: {
          closed_at: string | null
          created_at: string
          end_date: string
          id: string
          microgrid_id: string
          rate_schedule_id: string | null
          start_date: string
          status: Database["public"]["Enums"]["billing_period_status"]
          timezone: string
        }[]
        SetofOptions: {
          from: "*"
          to: "billing_periods"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      fn_create_tenant: {
        Args: {
          p_account_number?: string
          p_address_city?: string
          p_address_country?: string
          p_address_line1?: string
          p_address_line2?: string
          p_address_postal_code?: string
          p_address_region?: string
          p_customer_type?: string
          p_device_id?: string
          p_display_name: string
          p_geography_notes?: string
          p_meter_serial?: string
          p_meter_type?: string
          p_microgrid_id: string
          p_primary_email?: string
          p_primary_phone?: string
          p_unit_label?: string
        }
        Returns: string
      }
      fn_create_tenant_with_meter: {
        Args: {
          p_account_number?: string
          p_address_city?: string
          p_address_country?: string
          p_address_line1?: string
          p_address_line2?: string
          p_address_postal_code?: string
          p_address_region?: string
          p_customer_type?: string
          p_device_id: string
          p_display_name: string
          p_geography_notes?: string
          p_meter_serial?: string
          p_meter_type?: string
          p_microgrid_id: string
          p_primary_email?: string
          p_primary_phone?: string
          p_unit_label?: string
        }
        Returns: string
      }
      fn_delete_draft_billing_period: {
        Args: { _period_id: string }
        Returns: string
      }
      fn_edge_ids_all_nonempty: { Args: { ids: string[] }; Returns: boolean }
      fn_ems_decrypt_secret: { Args: { p_ciphertext: string }; Returns: string }
      fn_ems_encrypt_secret: { Args: { p_plaintext: string }; Returns: string }
      fn_entity_delete_community: { Args: { p_id: string }; Returns: number }
      fn_entity_delete_edge: { Args: { p_id: string }; Returns: number }
      fn_entity_delete_microgrid: { Args: { p_id: string }; Returns: number }
      fn_entity_delete_org: { Args: { p_id: string }; Returns: number }
      fn_erpnext_begin_create: {
        Args: {
          _connection_version: number
          _posting: string
          _run: string
          _worker: string
        }
        Returns: string
      }
      fn_erpnext_claim: {
        Args: {
          _connection_version: number
          _kind: string
          _limit: number
          _mapping_version: number
          _org: string
          _run: string
          _worker: string
        }
        Returns: {
          attempt_count: number
          create_connection_version: number
          customer_remote_name: string
          disposition: string
          error_code: string
          posting_id: string
          remote_name: string
          source_id: string
        }[]
      }
      fn_erpnext_connection_secret: {
        Args: {
          _api_key: string
          _base_url: string
          _org_id: string
          _version: number
        }
        Returns: string
      }
      fn_erpnext_connection_verified: {
        Args: {
          _actor: string
          _ok: boolean
          _org_id: string
          _version: number
        }
        Returns: {
          api_key: string
          base_url: string
          company: string
          created_at: string
          customers_mode: string
          cutover_date: string | null
          invoices_mode: string
          org_id: string
          updated_at: string
          updated_by: string | null
          verified_at: string | null
          verified_version: number | null
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "erpnext_connections"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_erpnext_create_refused: {
        Args: { _posting: string; _run: string; _worker: string }
        Returns: string
      }
      fn_erpnext_customer_missing: {
        Args: {
          _posting: string
          _remote_name: string
          _run: string
          _worker: string
        }
        Returns: string
      }
      fn_erpnext_enqueue: {
        Args: { _bills: string[]; _org: string; _run: string; _worker: string }
        Returns: {
          claimable: number
          customers_added: number
          invoices_added: number
          skipped_before_cutover: number
        }[]
      }
      fn_erpnext_mapping_name: {
        Args: { _code: string; _required: boolean; _value: string }
        Returns: string
      }
      fn_erpnext_mapping_snapshot: { Args: { _org_id: string }; Returns: Json }
      fn_erpnext_posting_due: {
        Args: {
          _cutover: string
          _mapping_version: number
          _p: Omit<
            Database["public"]["Tables"]["erpnext_postings"]["Row"],
            Database["public"]["Tables"]["erpnext_postings"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      fn_erpnext_record_remote: {
        Args: {
          _base_url: string
          _company: string
          _posting: string
          _remote_name: string
          _run: string
          _worker: string
        }
        Returns: string
      }
      fn_erpnext_release_unstarted: {
        Args: { _postings: string[]; _run: string; _worker: string }
        Returns: number
      }
      fn_erpnext_require_staff: {
        Args: { _org_id: string }
        Returns: undefined
      }
      fn_erpnext_retry_posting: {
        Args: { _org_id: string; _posting_id: string }
        Returns: {
          outcome: string
          status: string
          waits_for: string
        }[]
      }
      fn_erpnext_save_connection: {
        Args: {
          _api_key: string
          _api_secret?: string
          _base_url: string
          _company: string
          _org_id: string
        }
        Returns: {
          api_key: string
          base_url: string
          company: string
          created_at: string
          customers_mode: string
          cutover_date: string | null
          invoices_mode: string
          org_id: string
          updated_at: string
          updated_by: string | null
          verified_at: string | null
          verified_version: number | null
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "erpnext_connections"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_erpnext_save_mapping: {
        Args: {
          _cost_centers: Json
          _customer_contact: boolean
          _customer_group: string
          _energy_item: string
          _income_account: string
          _line_shape: string
          _org_id: string
          _receivable_account: string
          _service_charge_item: string
          _tax_account: string
          _territory: string
          _tier_items: Json
        }
        Returns: {
          created_at: string
          customer_contact: boolean
          customer_group: string | null
          energy_item: string
          income_account: string
          line_shape: string
          org_id: string
          receivable_account: string
          service_charge_item: string | null
          tax_account: string | null
          territory: string | null
          updated_at: string
          updated_by: string | null
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "erpnext_mappings"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_erpnext_save_selection: {
        Args: {
          _customers_mode: string
          _cutover_date?: string
          _invoices_mode: string
          _org_id: string
        }
        Returns: {
          api_key: string
          base_url: string
          company: string
          created_at: string
          customers_mode: string
          cutover_date: string | null
          invoices_mode: string
          org_id: string
          updated_at: string
          updated_by: string | null
          verified_at: string | null
          verified_version: number | null
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "erpnext_connections"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_erpnext_settle: {
        Args: {
          _code?: string
          _outcome: string
          _posted_total?: number
          _posting: string
          _run: string
          _worker: string
        }
        Returns: string
      }
      fn_erpnext_sync_begin: {
        Args: { _org: string; _run: string; _worker: string }
        Returns: undefined
      }
      fn_erpnext_sync_due: {
        Args: { _limit: number; _run: string; _worker: string }
        Returns: {
          api_key: string
          base_url: string
          claimable: number
          company: string
          connection_version: number
          customers_mode: string
          cutover_date: string
          invoices_mode: string
          org_id: string
          scan_after_id: string
        }[]
      }
      fn_erpnext_sync_mark: {
        Args: {
          _code: string
          _org: string
          _run: string
          _scan_after_id: string
          _worker: string
        }
        Returns: undefined
      }
      fn_erpnext_sync_tick: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      fn_erpnext_waiting_count: {
        Args: { _before: string; _kinds: string[]; _org_id: string }
        Returns: number
      }
      fn_finalize_user_invitation: {
        Args: {
          p_first_name: string
          p_last_name: string
          p_phone: string
          p_role: Database["public"]["Enums"]["user_role"]
          p_scope_id?: string
          p_user_id: string
        }
        Returns: undefined
      }
      fn_get_ems_basic_auth_password: {
        Args: { _microgrid_id: string }
        Returns: string
      }
      fn_get_ems_bearer_token: {
        Args: { _microgrid_id: string }
        Returns: string
      }
      fn_get_ems_keycloak_client_secret: {
        Args: { _microgrid_id: string }
        Returns: string
      }
      fn_get_ems_secret: { Args: { _microgrid_id: string }; Returns: string }
      fn_get_payment_merchant_secret: {
        Args: { _account_id: string }
        Returns: string
      }
      fn_list_ems_operators: {
        Args: { _microgrid_id: string }
        Returns: {
          display_name: string
          user_id: string
        }[]
      }
      fn_list_visible_users: {
        Args: { _target_user_ids?: string[] }
        Returns: {
          email: string
          email_confirmed_at: string
          ems_operator_count: number
          first_name: string
          last_name: string
          last_sign_in_at: string
          phone: string
          role: Database["public"]["Enums"]["user_role"]
          scope_id: string
          scope_type: Database["public"]["Enums"]["role_scope_type"]
          user_id: string
        }[]
      }
      fn_mgm_bootstrap_first_organization: {
        Args: {
          _address_city: string
          _address_country: string
          _address_line1?: string
          _address_line2?: string
          _address_postal_code?: string
          _address_region?: string
          _community_management_version: string
          _name: string
          _operator_user_id: string
          _organization_directory_version: string
        }
        Returns: {
          address_city: string | null
          address_country: string | null
          address_line1: string | null
          address_line2: string | null
          address_postal_code: string | null
          address_region: string | null
          created_at: string
          id: string
          name: string
        }
        SetofOptions: {
          from: "*"
          to: "organizations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_mgm_set_plugin_enabled: {
        Args: {
          _enabled: boolean
          _org_id: string
          _plugin_name: string
          _plugin_version: string
        }
        Returns: {
          created_at: string
          enabled: boolean
          id: string
          org_id: string
          plugin_name: string
          updated_at: string
          version: string
        }
        SetofOptions: {
          from: "*"
          to: "mgm_plugins"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_monitoring_apply: {
        Args: {
          _evaluations: Json
          _labels: Json
          _microgrid: string
          _run: string
          _turned_on_at: string
          _worker: string
        }
        Returns: {
          disposition: string
          escalated: number
          notices: number
          opened: number
          resolved: number
          unchecked: number
        }[]
      }
      fn_monitoring_coverage: {
        Args: { _microgrid_id: string }
        Returns: {
          detector: string
          last_reading_at: string
          last_usable_at: string
          subjects: number
          usable: number
        }[]
      }
      fn_monitoring_due: {
        Args: { _limit: number; _run: string; _worker: string }
        Returns: {
          microgrid_id: string
          microgrid_name: string
          org_id: string
          rules: Json
          states: Json
          timezone: string
          turned_on_at: string
        }[]
      }
      fn_monitoring_evaluate_tick: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      fn_monitoring_health: {
        Args: { _org_id: string }
        Returns: {
          last_attempt_at: string
          last_evaluated_at: string
          microgrid_id: string
        }[]
      }
      fn_monitoring_incident_facts_error: {
        Args: { _detector: string; _facts: Json }
        Returns: string
      }
      fn_monitoring_mark_attempt: {
        Args: { _microgrid: string; _run: string; _worker: string }
        Returns: number
      }
      fn_monitoring_number_problem: {
        Args: {
          _field: string
          _integer: boolean
          _max: number
          _min: number
          _object: Json
        }
        Returns: string
      }
      fn_monitoring_retain: {
        Args: { _limit: number; _run: string; _worker: string }
        Returns: {
          deleted: number
          oldest_eligible_seconds: number
        }[]
      }
      fn_monitoring_rule_params_error: {
        Args: { _detector: string; _params: Json }
        Returns: string
      }
      fn_monitoring_set_rule: {
        Args: {
          _detector: string
          _enabled: boolean
          _microgrid_id: string
          _params: Json
        }
        Returns: {
          created_at: string
          detector: string
          enabled: boolean
          id: string
          microgrid_id: string
          params: NonNullable<Json>
          updated_at: string
          updated_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "monitoring_rules"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_monitoring_subject_on_microgrid: {
        Args: { _device: string; _edge: string; _microgrid: string }
        Returns: boolean
      }
      fn_monitoring_turned_on_at: { Args: { _org_id: string }; Returns: string }
      fn_next_invoice_number: {
        Args: { p_community_id: string; p_year: number }
        Returns: number
      }
      fn_notifying_claim: {
        Args: { _limit: number; _org: string; _run: string; _worker: string }
        Returns: {
          address: string
          attempt_count: number
          channel: string
          delivery_id: string
          disposition: string
          error_code: string
          event: string
          facts: Json
          labels: Json
          notice_created_at: string
          notice_id: string
          organization_name: string
          severity: string
          source_id: string
          topic: string
        }[]
      }
      fn_notifying_deliver_post: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      fn_notifying_delivery_claimable: {
        Args: {
          _d: Omit<
            Database["public"]["Tables"]["notifying_deliveries"]["Row"],
            Database["public"]["Tables"]["notifying_deliveries"]["ComputedFields"]
          >
          _n: Omit<
            Database["public"]["Tables"]["notifying_notices"]["Row"],
            Database["public"]["Tables"]["notifying_notices"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      fn_notifying_due: {
        Args: { _run: string; _worker: string }
        Returns: {
          due: number
          failing: boolean
          oldest_due_at: string
          org_id: string
          overdue: boolean
        }[]
      }
      fn_notifying_enqueue: {
        Args: {
          _dedupe_key: string
          _event: string
          _facts: Json
          _labels: Json
          _org: string
          _severity: string
          _source_id: string
          _topic: string
          _worker: string
        }
        Returns: Record<string, unknown>
      }
      fn_notifying_health: {
        Args: { _org_id: string }
        Returns: {
          failed_last_7_days: number
          last_sent_at: string
          oldest_pending_at: string
          pending: number
          subscribers: number
          topic: string
        }[]
      }
      fn_notifying_overdue: { Args: { _due_at: string }; Returns: boolean }
      fn_notifying_prune: {
        Args: { _run: string; _worker: string }
        Returns: Record<string, unknown>
      }
      fn_notifying_recipient_is_staff: {
        Args: { _org_id: string; _user_id: string }
        Returns: boolean
      }
      fn_notifying_settle: {
        Args: {
          _delivery: string
          _error_code?: string
          _outcome: string
          _run: string
          _worker: string
        }
        Returns: string
      }
      fn_notifying_source_counts: {
        Args: { _org_id: string; _source_id: string; _topic: string }
        Returns: {
          dropped: number
          event: string
          failed: number
          notices: number
          pending: number
          sent: number
        }[]
      }
      fn_notifying_subscribe: {
        Args: {
          _channel: string
          _minimum_severity: string
          _org_id: string
          _topic: string
        }
        Returns: {
          channel: string
          created_at: string
          id: string
          minimum_severity: string
          org_id: string
          topic: string
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "notifying_subscriptions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_notifying_test_send: {
        Args: { _org_id: string }
        Returns: {
          address: string
          channel: string
          sends_per_day: number
          sends_today: number
        }[]
      }
      fn_notifying_unsubscribe: {
        Args: { _channel: string; _org_id: string; _topic: string }
        Returns: boolean
      }
      fn_operation_agent_run_finish: {
        Args: {
          _cost_micro: number
          _input_tokens: number
          _latency_ms: number
          _output_tokens: number
          _run_id: string
          _status: string
          _steps: number
          _tool_calls: number
          _trace: Json
        }
        Returns: {
          cost_micro: number
          ended_at: string | null
          harness_id: string
          harness_version: string
          id: string
          input_tokens: number
          latency_ms: number
          microgrid_id: string
          model_config_id: string
          operation_id: string
          org_id: string
          output_tokens: number
          started_at: string
          started_by: string | null
          status: Database["public"]["Enums"]["operation_agent_run_status"]
          steps: number
          tool_calls: number
          trace: NonNullable<Json>
        }
        SetofOptions: {
          from: "*"
          to: "operation_agent_runs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_operation_agent_run_reserve: {
        Args: {
          _harness_id: string
          _harness_version: string
          _model_config_id: string
          _operation_id: string
        }
        Returns: {
          cost_micro: number
          ended_at: string | null
          harness_id: string
          harness_version: string
          id: string
          input_tokens: number
          latency_ms: number
          microgrid_id: string
          model_config_id: string
          operation_id: string
          org_id: string
          output_tokens: number
          started_at: string
          started_by: string | null
          status: Database["public"]["Enums"]["operation_agent_run_status"]
          steps: number
          tool_calls: number
          trace: NonNullable<Json>
        }
        SetofOptions: {
          from: "*"
          to: "operation_agent_runs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_operation_agent_run_trace_shape_error: {
        Args: { _trace: Json }
        Returns: string
      }
      fn_operation_capture: {
        Args: {
          _attempt_key: string
          _content: Json
          _operation_id: string
          _outcome: Database["public"]["Enums"]["operation_evidence_outcome"]
        }
        Returns: Database["public"]["CompositeTypes"]["operation_capture_result"]
        SetofOptions: {
          from: "*"
          to: "operation_capture_result"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_operation_create: {
        Args: {
          _microgrid_id: string
          _window_date: string
          _window_tz: string
          _window_zone: Database["public"]["Enums"]["operation_window_zone"]
        }
        Returns: {
          created_at: string
          created_by: string | null
          ended_at: string | null
          ended_by: string | null
          failure_code:
            Database["public"]["Enums"]["operation_failure_code"] | null
          id: string
          microgrid_id: string
          org_id: string
          result: Json | null
          result_size: number | null
          status: Database["public"]["Enums"]["operation_status"]
          window_date: string
          window_tz: string
          window_zone: Database["public"]["Enums"]["operation_window_zone"]
        }
        SetofOptions: {
          from: "*"
          to: "operations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_operation_evidence_shape_error: {
        Args: {
          _content: Json
          _outcome: Database["public"]["Enums"]["operation_evidence_outcome"]
        }
        Returns: string
      }
      fn_operation_evidence_value_ok: {
        Args: { _kind: string; _v: Json }
        Returns: boolean
      }
      fn_operation_pointer_target: {
        Args: { _content: Json; _ptr: string }
        Returns: Json
      }
      fn_operation_result: {
        Args: { _operation_id: string; _result: Json }
        Returns: {
          created_at: string
          created_by: string | null
          ended_at: string | null
          ended_by: string | null
          failure_code:
            Database["public"]["Enums"]["operation_failure_code"] | null
          id: string
          microgrid_id: string
          org_id: string
          result: Json | null
          result_size: number | null
          status: Database["public"]["Enums"]["operation_status"]
          window_date: string
          window_tz: string
          window_zone: Database["public"]["Enums"]["operation_window_zone"]
        }
        SetofOptions: {
          from: "*"
          to: "operations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_operation_result_cites_ok: {
        Args: { _list: Json; _required: boolean }
        Returns: boolean
      }
      fn_operation_result_shape_error: {
        Args: { _result: Json }
        Returns: string
      }
      fn_operation_transition: {
        Args: {
          _failure_code?: Database["public"]["Enums"]["operation_failure_code"]
          _operation_id: string
          _to: Database["public"]["Enums"]["operation_status"]
        }
        Returns: {
          created_at: string
          created_by: string | null
          ended_at: string | null
          ended_by: string | null
          failure_code:
            Database["public"]["Enums"]["operation_failure_code"] | null
          id: string
          microgrid_id: string
          org_id: string
          result: Json | null
          result_size: number | null
          status: Database["public"]["Enums"]["operation_status"]
          window_date: string
          window_tz: string
          window_zone: Database["public"]["Enums"]["operation_window_zone"]
        }
        SetofOptions: {
          from: "*"
          to: "operations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_organization_email_sender_password: {
        Args: {
          _host: string
          _org_id: string
          _port: number
          _username: string
          _version: number
        }
        Returns: string
      }
      fn_payment_account_version: {
        Args: { _account_id: string; _org_id: string; _version: number }
        Returns: Json
      }
      fn_payment_commit_verification: {
        Args: {
          _amount: number
          _attempt_id: string
          _confirmation: string
          _currency: string
          _method: string
          _payload: Json
          _status: string
          _tracking: string
        }
        Returns: undefined
      }
      fn_payment_due_notifications: {
        Args: { _limit?: number }
        Returns: {
          attempt_count: number
          created_at: string
          id: string
          last_error: string | null
          merchant_reference: string
          next_retry_at: string
          org_id: string | null
          processed_attempt_id: string | null
          provider: string
          raw_payload: NonNullable<Json>
          status: string
          tracking_id: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "payment_notifications"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      fn_payment_enqueue_notification: {
        Args: {
          _org: string
          _payload: Json
          _reference: string
          _tracking: string
        }
        Returns: string
      }
      fn_payment_reconcile: {
        Args: {
          _action: string
          _actor: string
          _actor_client_id?: string
          _attempt_id: string
          _external_amount: number
          _notes: string
          _reference: string
        }
        Returns: undefined
      }
      fn_payment_reserve_checkout: {
        Args: {
          _account_id: string
          _account_version: number
          _amount: number
          _community_id: string
          _currency: string
          _line_item_id: string
          _org_id: string
          _reference: string
          _revision: string
        }
        Returns: {
          amount: number
          bill_revision_total: number
          bill_revision_updated_at: string | null
          checkout_url: string | null
          community_id: string | null
          created_at: string
          currency: string
          failure_code: string | null
          failure_message: string | null
          id: string
          line_item_id: string
          merchant_account_id: string | null
          merchant_account_version: number
          merchant_reference: string
          org_id: string
          provider: string
          provider_tracking_id: string | null
          resolve_notes: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "payment_attempts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_payment_run_worker: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      fn_payment_save_account: {
        Args: { _account_id: string; _expected_version: number; _payload: Json }
        Returns: string
      }
      fn_pin_billing_period_rate_schedule: {
        Args: { _period_id: string }
        Returns: string
      }
      fn_rate_schedule_save_version: {
        Args: {
          _microgrid_id: string
          _service_charge: number
          _tax_rate: number
          _tiers: Json
        }
        Returns: {
          created_at: string
          id: string
          microgrid_id: string
          service_charge: number
          service_charge_description: string | null
          tax_rate: number
          tiers: NonNullable<Json>
        }
        SetofOptions: {
          from: "*"
          to: "rate_schedules"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_record_first_line_item_with_audit: {
        Args: {
          _actor_kind?: string
          _actor_ref?: string
          _actor_user_id: string
          _audit_details: Json
          _billing_period_id: string
          _device_id: string
          _end_kwh: number
          _entered_by_user_id: string
          _manual_reason: string
          _rate_schedule_id: string
          _reading_source: Database["public"]["Enums"]["billing_line_item_reading_source"]
          _start_kwh: number
          _tenant_id: string
          _tier_breakdown: Json
          _total_amount: number
          _usage_kwh: number
        }
        Returns: {
          billing_period_id: string
          created_at: string
          device_id: string | null
          end_kwh: number | null
          entered_at: string | null
          entered_by_user_id: string | null
          id: string
          invoice_number: string | null
          issue_date: string | null
          manual_reason: string | null
          net_amount: number | null
          paid_at: string | null
          paid_by_user_id: string | null
          payment_failed_at: string | null
          payment_notes: string | null
          payment_refunded_at: string | null
          payment_status: Database["public"]["Enums"]["billing_line_item_payment_status"]
          pesapal_order_id: string | null
          pesapal_redirect_url: string | null
          reading_source: Database["public"]["Enums"]["billing_line_item_reading_source"]
          service_charge_amount: number | null
          short_slug: string | null
          start_kwh: number | null
          synthetic: boolean
          tax_amount: number | null
          tax_rate: number | null
          tenant_id: string
          tier_breakdown: NonNullable<Json>
          total_amount: number
          updated_at: string
          usage_kwh: number | null
        }
        SetofOptions: {
          from: "*"
          to: "billing_line_items"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_record_line_item_with_audit: {
        Args: {
          _actor_kind?: string
          _actor_ref?: string
          _actor_user_id: string
          _audit_details: Json
          _billing_period_id: string
          _device_id: string
          _end_kwh: number
          _entered_by_user_id: string
          _manual_reason: string
          _rate_schedule_id: string
          _reading_source: Database["public"]["Enums"]["billing_line_item_reading_source"]
          _start_kwh: number
          _tenant_id: string
          _tier_breakdown: Json
          _total_amount: number
          _usage_kwh: number
        }
        Returns: {
          billing_period_id: string
          created_at: string
          device_id: string | null
          end_kwh: number | null
          entered_at: string | null
          entered_by_user_id: string | null
          id: string
          invoice_number: string | null
          issue_date: string | null
          manual_reason: string | null
          net_amount: number | null
          paid_at: string | null
          paid_by_user_id: string | null
          payment_failed_at: string | null
          payment_notes: string | null
          payment_refunded_at: string | null
          payment_status: Database["public"]["Enums"]["billing_line_item_payment_status"]
          pesapal_order_id: string | null
          pesapal_redirect_url: string | null
          reading_source: Database["public"]["Enums"]["billing_line_item_reading_source"]
          service_charge_amount: number | null
          short_slug: string | null
          start_kwh: number | null
          synthetic: boolean
          tax_amount: number | null
          tax_rate: number | null
          tenant_id: string
          tier_breakdown: NonNullable<Json>
          total_amount: number
          updated_at: string
          usage_kwh: number | null
        }
        SetofOptions: {
          from: "*"
          to: "billing_line_items"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_regenerate_bill_with_audit: {
        Args: {
          _actor_kind?: string
          _actor_ref?: string
          _actor_user_id: string
          _audit_details: Json
          _billing_period_id: string
          _device_id: string
          _end_kwh: number
          _entered_by_user_id: string
          _expected: Json
          _manual_reason: string
          _rate_schedule_id: string
          _reading_source: Database["public"]["Enums"]["billing_line_item_reading_source"]
          _start_kwh: number
          _tenant_id: string
          _tier_breakdown: Json
          _total_amount: number
          _usage_kwh: number
        }
        Returns: {
          billing_period_id: string
          created_at: string
          device_id: string | null
          end_kwh: number | null
          entered_at: string | null
          entered_by_user_id: string | null
          id: string
          invoice_number: string | null
          issue_date: string | null
          manual_reason: string | null
          net_amount: number | null
          paid_at: string | null
          paid_by_user_id: string | null
          payment_failed_at: string | null
          payment_notes: string | null
          payment_refunded_at: string | null
          payment_status: Database["public"]["Enums"]["billing_line_item_payment_status"]
          pesapal_order_id: string | null
          pesapal_redirect_url: string | null
          reading_source: Database["public"]["Enums"]["billing_line_item_reading_source"]
          service_charge_amount: number | null
          short_slug: string | null
          start_kwh: number | null
          synthetic: boolean
          tax_amount: number | null
          tax_rate: number | null
          tenant_id: string
          tier_breakdown: NonNullable<Json>
          total_amount: number
          updated_at: string
          usage_kwh: number | null
        }
        SetofOptions: {
          from: "*"
          to: "billing_line_items"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_replace_tenant_device: {
        Args: {
          p_device_id: string
          p_effective_date: string
          p_tenant_id: string
        }
        Returns: string
      }
      fn_set_invoice_logo: {
        Args: { _community_id: string; _path: string }
        Returns: boolean
      }
      fn_site_checks_add_photo: {
        Args: {
          _bytes: number
          _content_type: string
          _height?: number
          _photo_id: string
          _result_id: string
          _storage_path: string
          _taken_at?: string
          _width?: number
        }
        Returns: {
          added_at: string
          added_by: string | null
          bytes: number
          content_type: string
          height: number | null
          id: string
          org_id: string
          result_id: string
          storage_path: string
          taken_at: string | null
          width: number | null
        }
        SetofOptions: {
          from: "*"
          to: "check_photos"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_site_checks_import: {
        Args: { _checklist: Json; _org_id: string }
        Returns: string
      }
      fn_site_checks_record: {
        Args: {
          _comment?: string
          _expected_revision?: number
          _reading?: number
          _result_id: string
          _status: string
        }
        Returns: {
          comment: string | null
          id: string
          line_id: string
          org_id: string
          reading_unit: string | null
          reading_value: number | null
          recorded_at: string | null
          recorded_by: string | null
          revision: number
          run_id: string
          status: string
        }
        SetofOptions: {
          from: "*"
          to: "check_results"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_site_checks_require_staff: {
        Args: { _org_id: string }
        Returns: undefined
      }
      fn_site_checks_run_counts: {
        Args: { _microgrid_id: string }
        Returns: {
          counts: Json
          run_id: string
        }[]
      }
      fn_site_checks_start_run: {
        Args: { _microgrid_id: string; _title?: string; _version_id: string }
        Returns: string
      }
      fn_site_checks_submit_run: {
        Args: { _run_id: string }
        Returns: {
          id: string
          microgrid_id: string
          org_id: string
          started_at: string
          started_by: string | null
          status: string
          submitted_at: string | null
          submitted_by: string | null
          title: string | null
          version_id: string
        }
        SetofOptions: {
          from: "*"
          to: "check_runs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fn_tenant_access_count: {
        Args: { _tenant_ids: string[] }
        Returns: number
      }
      fn_tenant_access_grant: {
        Args: { _actor: string; _tenant_id: string; _user_id: string }
        Returns: string
      }
      fn_tenant_access_list: {
        Args: { _tenant_id: string }
        Returns: {
          access_id: string
          created_at: string
          email: string
        }[]
      }
      fn_tenant_access_notice_claim: {
        Args: { _org_id: string }
        Returns: boolean
      }
      fn_tenant_access_revoke: {
        Args: { _access_id: string; _tenant_id: string }
        Returns: boolean
      }
      fn_tenant_billed_month: {
        Args: { _month: string; _tenant_id: string }
        Returns: {
          timezone: string
          usage_kwh: number
        }[]
      }
      fn_tenant_home: {
        Args: { _tenant_id: string }
        Returns: {
          currency: string
          display_name: string
          microgrid_id: string
          microgrid_name: string
          organization_id: string
          tenant_id: string
          timezone: string
          unit_label: string
        }[]
      }
      fn_tenant_shared_meter_days: {
        Args: { _from_date: string; _tenant_id: string; _to_date: string }
        Returns: {
          device_id: string
          effective_from: string
          effective_to: string
        }[]
      }
      fn_worker_job_spec: {
        Args: { _job: string }
        Returns: Record<string, unknown>
      }
      fn_worker_lease: {
        Args: { _job: string; _org_id?: string; _time_bound_seconds: number }
        Returns: {
          expires_at: string
          run_id: string
          status: string
          worker_id: string
        }[]
      }
      fn_worker_lease_live: {
        Args: { _job: string; _run_id: string; _worker_id: string }
        Returns: string
      }
      fn_worker_lease_settle: {
        Args: {
          _counts?: Json
          _error_code?: string
          _outcome: string
          _run_id: string
        }
        Returns: string
      }
      fn_worker_pause: {
        Args: { _hours: number; _job: string; _org_id?: string }
        Returns: {
          outcome: string
          paused_until: string
        }[]
      }
      fn_worker_resume: {
        Args: { _job: string; _org_id?: string }
        Returns: {
          outcome: string
        }[]
      }
      fn_worker_run_settle: {
        Args: {
          _counts?: Json
          _error_code?: string
          _outcome: string
          _run_id?: string
          _started_at?: string
          _worker_id: string
        }
        Returns: string
      }
      fn_worker_status: {
        Args: Record<PropertyKey, never>
        Returns: {
          checked_at: string
          created_at: string
          ended_at: string
          failure_limit: number
          failures_in_a_row: number
          job: string
          label: string
          last_run_ended_at: string
          last_run_error_code: string
          last_run_outcome: string
          last_run_started_at: string
          oldest_eligible_at: string
          oldest_eligible_seconds: number
          org_id: string
          paused_at: string
          paused_until: string
          scope_type: string
          worker_id: string
        }[]
      }
      is_super_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      mgm_plugin_enabled_for_org: {
        Args: { _org_id: string; _plugin_name: string }
        Returns: boolean
      }
      user_can_access_community: {
        Args: { _community_id: string }
        Returns: boolean
      }
      user_can_access_microgrid: {
        Args: { _microgrid_id: string }
        Returns: boolean
      }
      user_can_access_org: { Args: { _org_id: string }; Returns: boolean }
      user_can_access_tenant: { Args: { _tenant_id: string }; Returns: boolean }
      user_can_see_user_profile: {
        Args: { _target_user_id: string }
        Returns: boolean
      }
      user_is_tenant_of_device: {
        Args: { _device_id: string }
        Returns: boolean
      }
    }
    Enums: {
      billing_audit_event_type:
        | "period_created"
        | "period_closed"
        | "line_item_generated"
        | "line_item_regenerated"
        | "billing_period_created"
        | "token_generated"
        | "token_revoked"
        | "token_regenerated"
        | "tariff_reconciled"
      billing_line_item_payment_status:
        "unpaid" | "paid" | "failed" | "refunded" | "link_generated"
      billing_line_item_reading_source: "edge" | "manual"
      billing_period_status: "draft" | "closed"
      device_type:
        | "consumption_meter"
        | "grid_meter"
        | "pv_meter"
        | "battery"
        | "inverter"
        | "ev_charger"
        | "other"
      microgrid_ems_type: "cloud_aws" | "direct_url"
      operation_agent_run_status:
        | "running"
        | "completed"
        | "stopped_budget"
        | "stopped_cancel"
        | "error"
        | "expired"
      operation_capture_disposition: "stored" | "repeated" | "operation_failed"
      operation_evidence_outcome: "read" | "refused"
      operation_failure_code:
        | "access_refused"
        | "no_successful_read"
        | "window_changed"
        | "evidence_too_large"
        | "evidence_budget_full"
        | "expired"
      operation_status: "running" | "completed" | "failed" | "cancelled"
      operation_window_zone: "microgrid" | "fallback"
      payment_provider_type: "pesapal"
      role_scope_type: "org" | "microgrid" | "tenant"
      tenant_device_role:
        | "primary_consumption_meter"
        | "secondary_meter"
        | "battery"
        | "solar"
        | "ev_charger"
        | "other"
      user_role: "super_admin" | "org_manager" | "ems_operator" | "tenant"
    }
    CompositeTypes: {
      operation_capture_result: {
        disposition:
          Database["public"]["Enums"]["operation_capture_disposition"] | null
        evidence_id: string | null
        evidence_outcome:
          Database["public"]["Enums"]["operation_evidence_outcome"] | null
        evidence_size: number | null
        operation_status: Database["public"]["Enums"]["operation_status"] | null
        failure_code:
          Database["public"]["Enums"]["operation_failure_code"] | null
      }
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      billing_audit_event_type: [
        "period_created",
        "period_closed",
        "line_item_generated",
        "line_item_regenerated",
        "billing_period_created",
        "token_generated",
        "token_revoked",
        "token_regenerated",
        "tariff_reconciled",
      ],
      billing_line_item_payment_status: [
        "unpaid",
        "paid",
        "failed",
        "refunded",
        "link_generated",
      ],
      billing_line_item_reading_source: ["edge", "manual"],
      billing_period_status: ["draft", "closed"],
      device_type: [
        "consumption_meter",
        "grid_meter",
        "pv_meter",
        "battery",
        "inverter",
        "ev_charger",
        "other",
      ],
      microgrid_ems_type: ["cloud_aws", "direct_url"],
      operation_agent_run_status: [
        "running",
        "completed",
        "stopped_budget",
        "stopped_cancel",
        "error",
        "expired",
      ],
      operation_capture_disposition: ["stored", "repeated", "operation_failed"],
      operation_evidence_outcome: ["read", "refused"],
      operation_failure_code: [
        "access_refused",
        "no_successful_read",
        "window_changed",
        "evidence_too_large",
        "evidence_budget_full",
        "expired",
      ],
      operation_status: ["running", "completed", "failed", "cancelled"],
      operation_window_zone: ["microgrid", "fallback"],
      payment_provider_type: ["pesapal"],
      role_scope_type: ["org", "microgrid", "tenant"],
      tenant_device_role: [
        "primary_consumption_meter",
        "secondary_meter",
        "battery",
        "solar",
        "ev_charger",
        "other",
      ],
      user_role: ["super_admin", "org_manager", "ems_operator", "tenant"],
    },
  },
} as const
