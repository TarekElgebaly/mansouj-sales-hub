export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      app_secrets: {
        Row: {
          created_at: string
          name: string
          value: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          name: string
          value: string
        }
        Update: {
          created_at?: string
          name?: string
          value?: string
        }
        Relationships: []
      }
      areas: {
        Row: {
          active: boolean
          area: string
          city: string
          created_at: string
          delivery_notes: string | null
          id: string
          shipping_company: string | null
          shipping_cost: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          area: string
          city: string
          created_at?: string
          delivery_notes?: string | null
          id?: string
          shipping_company?: string | null
          shipping_cost?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          area?: string
          city?: string
          created_at?: string
          delivery_notes?: string | null
          id?: string
          shipping_company?: string | null
          shipping_cost?: number
          updated_at?: string
        }
        Relationships: []
      }
      bosta_baseline_closures: {
        Row: {
          cashout_ref: string | null
          category: string | null
          closed_at: string
          cod: number | null
          deducted_in_cash_earlier: number | null
          expected_net: number | null
          expense_status: string | null
          fee: number | null
          fee_final: boolean | null
          order_id: string | null
          order_number: string | null
          scope_at_close: string
          snapshot: NonNullable<Json>
          tracking_number: string
        }
        ComputedFields: never
        Insert: {
          cashout_ref?: string | null
          category?: string | null
          closed_at: string
          cod?: number | null
          deducted_in_cash_earlier?: number | null
          expected_net?: number | null
          expense_status?: string | null
          fee?: number | null
          fee_final?: boolean | null
          order_id?: string | null
          order_number?: string | null
          scope_at_close: string
          snapshot: NonNullable<Json>
          tracking_number: string
        }
        Update: {
          cashout_ref?: string | null
          category?: string | null
          closed_at?: string
          cod?: number | null
          deducted_in_cash_earlier?: number | null
          expected_net?: number | null
          expense_status?: string | null
          fee?: number | null
          fee_final?: boolean | null
          order_id?: string | null
          order_number?: string | null
          scope_at_close?: string
          snapshot?: NonNullable<Json>
          tracking_number?: string
        }
        Relationships: []
      }
      bosta_collection_audit: {
        Row: {
          action: string
          actor: string | null
          actor_name: string | null
          at: string
          details: Json | null
          id: number
          receipt_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor?: string | null
          actor_name?: string | null
          at?: string
          details?: Json | null
          id?: number
          receipt_id?: string | null
        }
        Update: {
          action?: string
          actor?: string | null
          actor_name?: string | null
          at?: string
          details?: Json | null
          id?: number
          receipt_id?: string | null
        }
        Relationships: []
      }
      bosta_cost_updates: {
        Row: {
          actual_cost: number | null
          applied_to_order: boolean
          bosta_reference: string | null
          created_at: string
          id: number
          mode: string | null
          note: string | null
          order_id: string
          previous_cost: number | null
          return_charge: number | null
          shipment_id: string
          source: string | null
          total_cost: number | null
          trigger: string
        }
        ComputedFields: never
        Insert: {
          actual_cost?: number | null
          applied_to_order: boolean
          bosta_reference?: string | null
          created_at?: string
          id?: number
          mode?: string | null
          note?: string | null
          order_id: string
          previous_cost?: number | null
          return_charge?: number | null
          shipment_id: string
          source?: string | null
          total_cost?: number | null
          trigger: string
        }
        Update: {
          actual_cost?: number | null
          applied_to_order?: boolean
          bosta_reference?: string | null
          created_at?: string
          id?: number
          mode?: string | null
          note?: string | null
          order_id?: string
          previous_cost?: number | null
          return_charge?: number | null
          shipment_id?: string
          source?: string | null
          total_cost?: number | null
          trigger?: string
        }
        Relationships: [
          {
            foreignKeyName: "bosta_cost_updates_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "bosta_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      bosta_deliveries: {
        Row: {
          bosta_delivery_id: string | null
          cashout_amount: number | null
          cashout_date: string | null
          cashout_ref: string | null
          cod: number | null
          created_at: string
          created_in_bosta_at: string | null
          deposited_at: string | null
          detail_checked_at: string | null
          exception_code: number | null
          fee_breakdown: Json | null
          fees: number | null
          list_seen_at: string | null
          match_note: string | null
          match_status: string
          online_amount: number | null
          online_paid: boolean | null
          order_id: string | null
          paid_direct_at: string | null
          paid_direct_by: string | null
          paid_direct_by_name: string | null
          payment_method: string | null
          payment_status: string | null
          shipment_id: string | null
          state: number | null
          terminal_at: string | null
          tracking_number: string
          type_code: number | null
          updated_at: string
          wallet_net: number | null
        }
        ComputedFields: never
        Insert: {
          bosta_delivery_id?: string | null
          cashout_amount?: number | null
          cashout_date?: string | null
          cashout_ref?: string | null
          cod?: number | null
          created_at?: string
          created_in_bosta_at?: string | null
          deposited_at?: string | null
          detail_checked_at?: string | null
          exception_code?: number | null
          fee_breakdown?: Json | null
          fees?: number | null
          list_seen_at?: string | null
          match_note?: string | null
          match_status?: string
          online_amount?: number | null
          online_paid?: boolean | null
          order_id?: string | null
          paid_direct_at?: string | null
          paid_direct_by?: string | null
          paid_direct_by_name?: string | null
          payment_method?: string | null
          payment_status?: string | null
          shipment_id?: string | null
          state?: number | null
          terminal_at?: string | null
          tracking_number: string
          type_code?: number | null
          updated_at?: string
          wallet_net?: number | null
        }
        Update: {
          bosta_delivery_id?: string | null
          cashout_amount?: number | null
          cashout_date?: string | null
          cashout_ref?: string | null
          cod?: number | null
          created_at?: string
          created_in_bosta_at?: string | null
          deposited_at?: string | null
          detail_checked_at?: string | null
          exception_code?: number | null
          fee_breakdown?: Json | null
          fees?: number | null
          list_seen_at?: string | null
          match_note?: string | null
          match_status?: string
          online_amount?: number | null
          online_paid?: boolean | null
          order_id?: string | null
          paid_direct_at?: string | null
          paid_direct_by?: string | null
          paid_direct_by_name?: string | null
          payment_method?: string | null
          payment_status?: string | null
          shipment_id?: string | null
          state?: number | null
          terminal_at?: string | null
          tracking_number?: string
          type_code?: number | null
          updated_at?: string
          wallet_net?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_deliveries_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "bosta_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      bosta_events: {
        Row: {
          bosta_delivery_id: string | null
          dedupe_key: string
          event_at: string | null
          exception_code: number | null
          id: number
          payload: Json | null
          received_at: string
          shipment_id: string | null
          source: string
          state: number | null
          tracking_number: string | null
        }
        ComputedFields: never
        Insert: {
          bosta_delivery_id?: string | null
          dedupe_key: string
          event_at?: string | null
          exception_code?: number | null
          id?: number
          payload?: Json | null
          received_at?: string
          shipment_id?: string | null
          source?: string
          state?: number | null
          tracking_number?: string | null
        }
        Update: {
          bosta_delivery_id?: string | null
          dedupe_key?: string
          event_at?: string | null
          exception_code?: number | null
          id?: number
          payload?: Json | null
          received_at?: string
          shipment_id?: string | null
          source?: string
          state?: number | null
          tracking_number?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bosta_events_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "bosta_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      bosta_location_map: {
        Row: {
          created_at: string
          district_id: string
          match_key: string
          set_by: string | null
          set_by_name: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          district_id: string
          match_key: string
          set_by?: string | null
          set_by_name?: string | null
        }
        Update: {
          created_at?: string
          district_id?: string
          match_key?: string
          set_by?: string | null
          set_by_name?: string | null
        }
        Relationships: []
      }
      bosta_locations: {
        Row: {
          city_id: string
          city_name: string
          city_name_ar: string | null
          district_id: string
          district_name: string | null
          district_name_ar: string | null
          drop_off: boolean | null
          refreshed_at: string
          zone_id: string | null
          zone_name: string | null
        }
        ComputedFields: never
        Insert: {
          city_id: string
          city_name: string
          city_name_ar?: string | null
          district_id: string
          district_name?: string | null
          district_name_ar?: string | null
          drop_off?: boolean | null
          refreshed_at?: string
          zone_id?: string | null
          zone_name?: string | null
        }
        Update: {
          city_id?: string
          city_name?: string
          city_name_ar?: string | null
          district_id?: string
          district_name?: string | null
          district_name_ar?: string | null
          drop_off?: boolean | null
          refreshed_at?: string
          zone_id?: string | null
          zone_name?: string | null
        }
        Relationships: []
      }
      bosta_payout_closures: {
        Row: {
          closed_at: string
          reference: string
          snapshot: NonNullable<Json>
          status_at_close: string
        }
        ComputedFields: never
        Insert: {
          closed_at: string
          reference: string
          snapshot: NonNullable<Json>
          status_at_close: string
        }
        Update: {
          closed_at?: string
          reference?: string
          snapshot?: NonNullable<Json>
          status_at_close?: string
        }
        Relationships: []
      }
      bosta_payouts: {
        Row: {
          amount: number | null
          bosta_fees: number | null
          collected: number | null
          consistent: boolean | null
          description: string | null
          fetched_at: string | null
          method: string | null
          note: string | null
          other_charges: number | null
          other_credits: number | null
          parts: Json | null
          payout_date: string | null
          pickup_fees: number | null
          recorded_by: string | null
          reference: string
          seen_at: string
          source: string | null
        }
        ComputedFields: never
        Insert: {
          amount?: number | null
          bosta_fees?: number | null
          collected?: number | null
          consistent?: boolean | null
          description?: string | null
          fetched_at?: string | null
          method?: string | null
          note?: string | null
          other_charges?: number | null
          other_credits?: number | null
          parts?: Json | null
          payout_date?: string | null
          pickup_fees?: number | null
          recorded_by?: string | null
          reference: string
          seen_at?: string
          source?: string | null
        }
        Update: {
          amount?: number | null
          bosta_fees?: number | null
          collected?: number | null
          consistent?: boolean | null
          description?: string | null
          fetched_at?: string | null
          method?: string | null
          note?: string | null
          other_charges?: number | null
          other_credits?: number | null
          parts?: Json | null
          payout_date?: string | null
          pickup_fees?: number | null
          recorded_by?: string | null
          reference?: string
          seen_at?: string
          source?: string | null
        }
        Relationships: []
      }
      bosta_receipt_items: {
        Row: {
          allocated_amount: number
          category: string | null
          cod: number
          expected_net: number
          fee: number
          fee_final: boolean
          id: string
          kind: string
          order_id: string | null
          receipt_id: string
          scope: string | null
          tracking_number: string
          voided: boolean
        }
        ComputedFields: never
        Insert: {
          allocated_amount: number
          category?: string | null
          cod: number
          expected_net: number
          fee: number
          fee_final: boolean
          id?: string
          kind: string
          order_id?: string | null
          receipt_id: string
          scope?: string | null
          tracking_number: string
          voided?: boolean
        }
        Update: {
          allocated_amount?: number
          category?: string | null
          cod?: number
          expected_net?: number
          fee?: number
          fee_final?: boolean
          id?: string
          kind?: string
          order_id?: string | null
          receipt_id?: string
          scope?: string | null
          tracking_number?: string
          voided?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "bosta_receipt_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "bosta_receipts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "fin_bosta_cod_reversals"
            referencedColumns: ["receipt_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "fin_bosta_fee_offsets"
            referencedColumns: ["receipt_id"]
          },
        ]
      }
      bosta_receipts: {
        Row: {
          account_id: string
          bosta_reported_amount: number | null
          cash_amount: number
          cash_txn_id: string | null
          cfo_action_id: string | null
          confirmed_at: string
          confirmed_by: string | null
          confirmed_by_name: string | null
          expected_at_confirm: number
          expense_id: string | null
          id: string
          idem_key: string
          notes: string | null
          other_charges: number
          other_charges_note: string | null
          payout_ref: string | null
          pickup_expense_created: boolean
          pickup_expense_id: string | null
          pickup_fees: number
          previous_portion: number
          previously_collected: number
          previously_deducted: number
          received_amount: number
          received_date: string
          transfer_ref: string | null
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          voided_by_name: string | null
        }
        ComputedFields: never
        Insert: {
          account_id: string
          bosta_reported_amount?: number | null
          cash_amount: number
          cash_txn_id?: string | null
          cfo_action_id?: string | null
          confirmed_at?: string
          confirmed_by?: string | null
          confirmed_by_name?: string | null
          expected_at_confirm: number
          expense_id?: string | null
          id?: string
          idem_key: string
          notes?: string | null
          other_charges?: number
          other_charges_note?: string | null
          payout_ref?: string | null
          pickup_expense_created?: boolean
          pickup_expense_id?: string | null
          pickup_fees?: number
          previous_portion?: number
          previously_collected?: number
          previously_deducted?: number
          received_amount: number
          received_date: string
          transfer_ref?: string | null
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
          voided_by_name?: string | null
        }
        Update: {
          account_id?: string
          bosta_reported_amount?: number | null
          cash_amount?: number
          cash_txn_id?: string | null
          cfo_action_id?: string | null
          confirmed_at?: string
          confirmed_by?: string | null
          confirmed_by_name?: string | null
          expected_at_confirm?: number
          expense_id?: string | null
          id?: string
          idem_key?: string
          notes?: string | null
          other_charges?: number
          other_charges_note?: string | null
          payout_ref?: string | null
          pickup_expense_created?: boolean
          pickup_expense_id?: string | null
          pickup_fees?: number
          previous_portion?: number
          previously_collected?: number
          previously_deducted?: number
          received_amount?: number
          received_date?: string
          transfer_ref?: string | null
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
          voided_by_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bosta_receipts_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "fin_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipts_cash_txn_id_fkey"
            columns: ["cash_txn_id"]
            isOneToOne: false
            referencedRelation: "fin_cash_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipts_cash_txn_id_fkey"
            columns: ["cash_txn_id"]
            isOneToOne: false
            referencedRelation: "fin_possible_duplicate_movements"
            referencedColumns: ["duplicate_of"]
          },
          {
            foreignKeyName: "bosta_receipts_cash_txn_id_fkey"
            columns: ["cash_txn_id"]
            isOneToOne: false
            referencedRelation: "fin_possible_duplicate_movements"
            referencedColumns: ["id"]
          },
        ]
      }
      bosta_settings: {
        Row: {
          baseline_at: string | null
          baseline_note: string | null
          collections_cutover_at: string | null
          collections_from: string
          collections_sync: Json | null
          cost_fields: string[]
          id: boolean
          locations_refreshed_at: string | null
          package_type: string
          probe: Json | null
          probe_at: string | null
          return_fields: string[]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          baseline_at?: string | null
          baseline_note?: string | null
          collections_cutover_at?: string | null
          collections_from?: string
          collections_sync?: Json | null
          cost_fields?: string[]
          id?: boolean
          locations_refreshed_at?: string | null
          package_type?: string
          probe?: Json | null
          probe_at?: string | null
          return_fields?: string[]
          updated_at?: string
        }
        Update: {
          baseline_at?: string | null
          baseline_note?: string | null
          collections_cutover_at?: string | null
          collections_from?: string
          collections_sync?: Json | null
          cost_fields?: string[]
          id?: boolean
          locations_refreshed_at?: string | null
          package_type?: string
          probe?: Json | null
          probe_at?: string | null
          return_fields?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      bosta_shipments: {
        Row: {
          actual_shipping_cost: number | null
          bosta_delivery_id: string | null
          business_reference: string | null
          cod_amount: number | null
          cost_attempts: number
          cost_checked_at: string | null
          cost_source: string | null
          cost_status: string
          cost_trigger: string | null
          cost_verified_at: string | null
          created_at: string
          created_in_bosta_at: string | null
          delivered_at: string | null
          error: string | null
          id: string
          last_exception_code: number | null
          last_state: number | null
          last_state_at: string | null
          order_id: string
          previous_shipping_cost: number | null
          refused_at: string | null
          request: Json | null
          response: Json | null
          return_charge: number | null
          returned_at: string | null
          status: string
          submitted_at: string
          submitted_by: string | null
          submitted_by_name: string | null
          tracking_number: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          actual_shipping_cost?: number | null
          bosta_delivery_id?: string | null
          business_reference?: string | null
          cod_amount?: number | null
          cost_attempts?: number
          cost_checked_at?: string | null
          cost_source?: string | null
          cost_status?: string
          cost_trigger?: string | null
          cost_verified_at?: string | null
          created_at?: string
          created_in_bosta_at?: string | null
          delivered_at?: string | null
          error?: string | null
          id?: string
          last_exception_code?: number | null
          last_state?: number | null
          last_state_at?: string | null
          order_id: string
          previous_shipping_cost?: number | null
          refused_at?: string | null
          request?: Json | null
          response?: Json | null
          return_charge?: number | null
          returned_at?: string | null
          status?: string
          submitted_at?: string
          submitted_by?: string | null
          submitted_by_name?: string | null
          tracking_number?: string | null
          updated_at?: string
        }
        Update: {
          actual_shipping_cost?: number | null
          bosta_delivery_id?: string | null
          business_reference?: string | null
          cod_amount?: number | null
          cost_attempts?: number
          cost_checked_at?: string | null
          cost_source?: string | null
          cost_status?: string
          cost_trigger?: string | null
          cost_verified_at?: string | null
          created_at?: string
          created_in_bosta_at?: string | null
          delivered_at?: string | null
          error?: string | null
          id?: string
          last_exception_code?: number | null
          last_state?: number | null
          last_state_at?: string | null
          order_id?: string
          previous_shipping_cost?: number | null
          refused_at?: string | null
          request?: Json | null
          response?: Json | null
          return_charge?: number | null
          returned_at?: string | null
          status?: string
          submitted_at?: string
          submitted_by?: string | null
          submitted_by_name?: string | null
          tracking_number?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bosta_shipments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_shipments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_shipments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_shipments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_shipments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_shipments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      cfo_actions: {
        Row: {
          affected: Json | null
          after: Json | null
          before: Json | null
          conversation_id: string | null
          created_at: string
          created_by: string | null
          decided_at: string | null
          decided_by: string | null
          dedupe_key: string | null
          error: string | null
          executed_at: string | null
          id: string
          instruction: string | null
          kind: string
          params: NonNullable<Json>
          params_hash: string | null
          preview: Json | null
          raw_args: Json | null
          result: Json | null
          reversal_of: string | null
          status: string
          verification: Json | null
        }
        ComputedFields: never
        Insert: {
          affected?: Json | null
          after?: Json | null
          before?: Json | null
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          decided_at?: string | null
          decided_by?: string | null
          dedupe_key?: string | null
          error?: string | null
          executed_at?: string | null
          id?: string
          instruction?: string | null
          kind: string
          params: NonNullable<Json>
          params_hash?: string | null
          preview?: Json | null
          raw_args?: Json | null
          result?: Json | null
          reversal_of?: string | null
          status?: string
          verification?: Json | null
        }
        Update: {
          affected?: Json | null
          after?: Json | null
          before?: Json | null
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          decided_at?: string | null
          decided_by?: string | null
          dedupe_key?: string | null
          error?: string | null
          executed_at?: string | null
          id?: string
          instruction?: string | null
          kind?: string
          params?: NonNullable<Json>
          params_hash?: string | null
          preview?: Json | null
          raw_args?: Json | null
          result?: Json | null
          reversal_of?: string | null
          status?: string
          verification?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "cfo_actions_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "cfo_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cfo_actions_reversal_of_fkey"
            columns: ["reversal_of"]
            isOneToOne: false
            referencedRelation: "cfo_actions"
            referencedColumns: ["id"]
          },
        ]
      }
      cfo_conversations: {
        Row: {
          created_at: string
          id: string
          title: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          title?: string | null
          updated_at?: string
          user_id?: string
        }
        Update: {
          created_at?: string
          id?: string
          title?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      cfo_knowledge: {
        Row: {
          active: boolean
          approved_at: string
          approved_by: string | null
          created_at: string
          id: string
          rule: string
          source: string | null
          status: string
          supplier_id: string | null
          topic: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          approved_at?: string
          approved_by?: string | null
          created_at?: string
          id?: string
          rule: string
          source?: string | null
          status?: string
          supplier_id?: string | null
          topic: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          approved_at?: string
          approved_by?: string | null
          created_at?: string
          id?: string
          rule?: string
          source?: string | null
          status?: string
          supplier_id?: string | null
          topic?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cfo_knowledge_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_supplier_balances"
            referencedColumns: ["supplier_id"]
          },
          {
            foreignKeyName: "cfo_knowledge_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      cfo_knowledge_history: {
        Row: {
          change: string
          changed_at: string
          changed_by: string | null
          id: string
          knowledge_id: string
          new_active: boolean | null
          new_rule: string | null
          old_active: boolean | null
          old_rule: string | null
        }
        ComputedFields: never
        Insert: {
          change: string
          changed_at?: string
          changed_by?: string | null
          id?: string
          knowledge_id: string
          new_active?: boolean | null
          new_rule?: string | null
          old_active?: boolean | null
          old_rule?: string | null
        }
        Update: {
          change?: string
          changed_at?: string
          changed_by?: string | null
          id?: string
          knowledge_id?: string
          new_active?: boolean | null
          new_rule?: string | null
          old_active?: boolean | null
          old_rule?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cfo_knowledge_history_knowledge_id_fkey"
            columns: ["knowledge_id"]
            isOneToOne: false
            referencedRelation: "cfo_knowledge"
            referencedColumns: ["id"]
          },
        ]
      }
      cfo_messages: {
        Row: {
          content: string
          conversation_id: string
          created_at: string
          id: string
          meta: Json | null
          role: string
        }
        ComputedFields: never
        Insert: {
          content: string
          conversation_id: string
          created_at?: string
          id?: string
          meta?: Json | null
          role: string
        }
        Update: {
          content?: string
          conversation_id?: string
          created_at?: string
          id?: string
          meta?: Json | null
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "cfo_messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "cfo_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      cfo_reports: {
        Row: {
          conversation_id: string | null
          created_at: string
          created_by: string | null
          data: NonNullable<Json>
          id: string
          kind: string
          params: Json | null
          title: string
        }
        ComputedFields: never
        Insert: {
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          data: NonNullable<Json>
          id?: string
          kind: string
          params?: Json | null
          title: string
        }
        Update: {
          conversation_id?: string | null
          created_at?: string
          created_by?: string | null
          data?: NonNullable<Json>
          id?: string
          kind?: string
          params?: Json | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "cfo_reports_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "cfo_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      cfo_task_events: {
        Row: {
          at: string
          by: string | null
          event: string
          id: string
          note: string | null
          task_id: string
        }
        ComputedFields: never
        Insert: {
          at?: string
          by?: string | null
          event: string
          id?: string
          note?: string | null
          task_id: string
        }
        Update: {
          at?: string
          by?: string | null
          event?: string
          id?: string
          note?: string | null
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cfo_task_events_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "cfo_tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      cfo_tasks: {
        Row: {
          amount: number | null
          category: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          dedupe_key: string | null
          detail: string | null
          details: Json | null
          due_date: string | null
          id: string
          kind: string
          last_seen_at: string
          link: string | null
          priority: string
          recommended_action: string | null
          recurrence: string | null
          related_id: string | null
          related_label: string | null
          related_type: string | null
          severity: string
          snoozed_until: string | null
          source: string
          status: string
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount?: number | null
          category?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          dedupe_key?: string | null
          detail?: string | null
          details?: Json | null
          due_date?: string | null
          id?: string
          kind: string
          last_seen_at?: string
          link?: string | null
          priority?: string
          recommended_action?: string | null
          recurrence?: string | null
          related_id?: string | null
          related_label?: string | null
          related_type?: string | null
          severity?: string
          snoozed_until?: string | null
          source?: string
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          amount?: number | null
          category?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          dedupe_key?: string | null
          detail?: string | null
          details?: Json | null
          due_date?: string | null
          id?: string
          kind?: string
          last_seen_at?: string
          link?: string | null
          priority?: string
          recommended_action?: string | null
          recurrence?: string | null
          related_id?: string | null
          related_label?: string | null
          related_type?: string | null
          severity?: string
          snoozed_until?: string | null
          source?: string
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      cfo_watch_rules: {
        Row: {
          active: boolean
          created_at: string
          created_by: string | null
          id: string
          kind: string
          params: NonNullable<Json>
          title: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          id?: string
          kind: string
          params?: NonNullable<Json>
          title?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          params?: NonNullable<Json>
          title?: string | null
        }
        Relationships: []
      }
      customers: {
        Row: {
          area: string | null
          city: string | null
          created_at: string
          full_address: string | null
          full_name: string
          id: string
          notes: string | null
          phone: string
          second_phone: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          area?: string | null
          city?: string | null
          created_at?: string
          full_address?: string | null
          full_name: string
          id?: string
          notes?: string | null
          phone: string
          second_phone?: string | null
          updated_at?: string
        }
        Update: {
          area?: string | null
          city?: string | null
          created_at?: string
          full_address?: string | null
          full_name?: string
          id?: string
          notes?: string | null
          phone?: string
          second_phone?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      employees: {
        Row: {
          active: boolean
          created_at: string
          id: string
          monthly_salary: number
          name: string
          pay_basis: string
          pay_rate: number | null
          role: string
          sort_order: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          monthly_salary?: number
          name: string
          pay_basis?: string
          pay_rate?: number | null
          role: string
          sort_order?: number | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          monthly_salary?: number
          name?: string
          pay_basis?: string
          pay_rate?: number | null
          role?: string
          sort_order?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      expenses: {
        Row: {
          amount: number
          bosta_payout_ref: string | null
          category: string
          cfo_action_id: string | null
          created_at: string
          description: string | null
          expense_date: string
          id: string
          paid_from_account_id: string | null
          subcategory: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          bosta_payout_ref?: string | null
          category: string
          cfo_action_id?: string | null
          created_at?: string
          description?: string | null
          expense_date?: string
          id?: string
          paid_from_account_id?: string | null
          subcategory?: string | null
          updated_at?: string
        }
        Update: {
          amount?: number
          bosta_payout_ref?: string | null
          category?: string
          cfo_action_id?: string | null
          created_at?: string
          description?: string | null
          expense_date?: string
          id?: string
          paid_from_account_id?: string | null
          subcategory?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "expenses_paid_from_account_id_fkey"
            columns: ["paid_from_account_id"]
            isOneToOne: false
            referencedRelation: "fin_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_accounts: {
        Row: {
          active: boolean
          collections_from: string | null
          created_at: string
          id: string
          kind: string
          name: string
          opening_balance: number | null
          opening_date: string | null
          receives_collections: boolean
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          collections_from?: string | null
          created_at?: string
          id?: string
          kind: string
          name: string
          opening_balance?: number | null
          opening_date?: string | null
          receives_collections?: boolean
        }
        Update: {
          active?: boolean
          collections_from?: string | null
          created_at?: string
          id?: string
          kind?: string
          name?: string
          opening_balance?: number | null
          opening_date?: string | null
          receives_collections?: boolean
        }
        Relationships: []
      }
      fin_cash_transactions: {
        Row: {
          account_id: string
          amount: number
          category: string
          cfo_action_id: string | null
          counterparty: string | null
          created_at: string
          created_by: string | null
          description: string | null
          expense_id: string | null
          external_ref: string | null
          id: string
          import_batch: string | null
          order_id: string | null
          purchase_id: string | null
          source: string
          status: string
          supplier_payment_id: string | null
          txn_date: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          amount: number
          category?: string
          cfo_action_id?: string | null
          counterparty?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          expense_id?: string | null
          external_ref?: string | null
          id?: string
          import_batch?: string | null
          order_id?: string | null
          purchase_id?: string | null
          source?: string
          status?: string
          supplier_payment_id?: string | null
          txn_date: string
        }
        Update: {
          account_id?: string
          amount?: number
          category?: string
          cfo_action_id?: string | null
          counterparty?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          expense_id?: string | null
          external_ref?: string | null
          id?: string
          import_batch?: string | null
          order_id?: string | null
          purchase_id?: string | null
          source?: string
          status?: string
          supplier_payment_id?: string | null
          txn_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_cash_transactions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "fin_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_cash_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_cash_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_cash_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_cash_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_cash_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_cash_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_cash_transactions_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_outstanding_deliveries"
            referencedColumns: ["purchase_id"]
          },
          {
            foreignKeyName: "fin_cash_transactions_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_purchases"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_historical_collected: {
        Row: {
          amount_at_confirmation: number | null
          confirmed_on: string
          note: string
          order_id: string
          order_number: string | null
          order_status_at_confirmation: string | null
        }
        ComputedFields: never
        Insert: {
          amount_at_confirmation?: number | null
          confirmed_on?: string
          note?: string
          order_id: string
          order_number?: string | null
          order_status_at_confirmation?: string | null
        }
        Update: {
          amount_at_confirmation?: number | null
          confirmed_on?: string
          note?: string
          order_id?: string
          order_number?: string | null
          order_status_at_confirmation?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "fin_historical_collected_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_historical_collected_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_historical_collected_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_historical_collected_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_historical_collected_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_historical_collected_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_holidays: {
        Row: {
          created_at: string
          holiday_date: string
          name: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          holiday_date: string
          name?: string | null
        }
        Update: {
          created_at?: string
          holiday_date?: string
          name?: string | null
        }
        Relationships: []
      }
      fin_inventory_receipt_lines: {
        Row: {
          id: string
          inventory_item_id: string | null
          purchase_line_id: string
          quantity: number
          receipt_id: string
          shopify_adjusted_at: string | null
          shopify_error: string | null
          shopify_status: string
          sku: string
          unit_cost: number | null
        }
        ComputedFields: never
        Insert: {
          id?: string
          inventory_item_id?: string | null
          purchase_line_id: string
          quantity: number
          receipt_id: string
          shopify_adjusted_at?: string | null
          shopify_error?: string | null
          shopify_status?: string
          sku: string
          unit_cost?: number | null
        }
        Update: {
          id?: string
          inventory_item_id?: string | null
          purchase_line_id?: string
          quantity?: number
          receipt_id?: string
          shopify_adjusted_at?: string | null
          shopify_error?: string | null
          shopify_status?: string
          sku?: string
          unit_cost?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "fin_inventory_receipt_lines_purchase_line_id_fkey"
            columns: ["purchase_line_id"]
            isOneToOne: false
            referencedRelation: "fin_purchase_line_receipts"
            referencedColumns: ["purchase_line_id"]
          },
          {
            foreignKeyName: "fin_inventory_receipt_lines_purchase_line_id_fkey"
            columns: ["purchase_line_id"]
            isOneToOne: false
            referencedRelation: "fin_purchase_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_inventory_receipt_lines_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "fin_inventory_receipts"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_inventory_receipts: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          purchase_id: string
          receipt_date: string
          status: string
          update_costs: boolean
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          purchase_id: string
          receipt_date: string
          status?: string
          update_costs?: boolean
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          purchase_id?: string
          receipt_date?: string
          status?: string
          update_costs?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "fin_inventory_receipts_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_outstanding_deliveries"
            referencedColumns: ["purchase_id"]
          },
          {
            foreignKeyName: "fin_inventory_receipts_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_purchases"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_kashier_issues: {
        Row: {
          created_at: string
          created_by: string | null
          note: string | null
          payout_date: string
          resolved: boolean
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          note?: string | null
          payout_date: string
          resolved?: boolean
        }
        Update: {
          created_at?: string
          created_by?: string | null
          note?: string | null
          payout_date?: string
          resolved?: boolean
        }
        Relationships: []
      }
      fin_payment_allocations: {
        Row: {
          amount: number
          payment_id: string
          purchase_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          payment_id: string
          purchase_id: string
        }
        Update: {
          amount?: number
          payment_id?: string
          purchase_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_payment_allocations_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "fin_supplier_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_payment_allocations_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_outstanding_deliveries"
            referencedColumns: ["purchase_id"]
          },
          {
            foreignKeyName: "fin_payment_allocations_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_purchases"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_payroll_snapshots: {
        Row: {
          amount: number
          basis_amount: number | null
          basis_month: string | null
          employee_id: string
          final: boolean
          month: string
          taken_at: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          basis_amount?: number | null
          basis_month?: string | null
          employee_id: string
          final?: boolean
          month: string
          taken_at?: string
        }
        Update: {
          amount?: number
          basis_amount?: number | null
          basis_month?: string | null
          employee_id?: string
          final?: boolean
          month?: string
          taken_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_payroll_snapshots_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_prepaid_shipping_entries: {
        Row: {
          amount: number
          created_at: string
          entry_date: string
          id: string
          note: string | null
          order_id: string
          source: string
          target_total: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          entry_date: string
          id?: string
          note?: string | null
          order_id: string
          source: string
          target_total: number
        }
        Update: {
          amount?: number
          created_at?: string
          entry_date?: string
          id?: string
          note?: string | null
          order_id?: string
          source?: string
          target_total?: number
        }
        Relationships: [
          {
            foreignKeyName: "fin_prepaid_shipping_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_prepaid_shipping_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_prepaid_shipping_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_prepaid_shipping_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_prepaid_shipping_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_prepaid_shipping_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_purchase_lines: {
        Row: {
          color: string | null
          created_at: string
          discount: number
          id: string
          inventory_item_id: string | null
          line_no: number | null
          line_total: number | null
          match_candidates: Json | null
          match_status: string
          previous_invoice: string | null
          previous_unit_cost: number | null
          price_change_pct: number | null
          product_type: string | null
          purchase_id: string
          quantity: number
          shopify_variant_id: string | null
          size: string | null
          sku: string | null
          supplier_description: string | null
          tax: number
          unit_cost: number | null
        }
        ComputedFields: never
        Insert: {
          color?: string | null
          created_at?: string
          discount?: number
          id?: string
          inventory_item_id?: string | null
          line_no?: number | null
          line_total?: number | null
          match_candidates?: Json | null
          match_status?: string
          previous_invoice?: string | null
          previous_unit_cost?: number | null
          price_change_pct?: number | null
          product_type?: string | null
          purchase_id: string
          quantity?: number
          shopify_variant_id?: string | null
          size?: string | null
          sku?: string | null
          supplier_description?: string | null
          tax?: number
          unit_cost?: number | null
        }
        Update: {
          color?: string | null
          created_at?: string
          discount?: number
          id?: string
          inventory_item_id?: string | null
          line_no?: number | null
          line_total?: number | null
          match_candidates?: Json | null
          match_status?: string
          previous_invoice?: string | null
          previous_unit_cost?: number | null
          price_change_pct?: number | null
          product_type?: string | null
          purchase_id?: string
          quantity?: number
          shopify_variant_id?: string | null
          size?: string | null
          sku?: string | null
          supplier_description?: string | null
          tax?: number
          unit_cost?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "fin_purchase_lines_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_outstanding_deliveries"
            referencedColumns: ["purchase_id"]
          },
          {
            foreignKeyName: "fin_purchase_lines_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_purchases"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_purchases: {
        Row: {
          amount: number
          attachment_path: string | null
          cfo_action_id: string | null
          created_at: string
          created_by: string | null
          description: string | null
          discount_total: number | null
          due_date: string | null
          extraction: Json | null
          id: string
          invoice_number: string | null
          payment_terms: string | null
          posted_at: string | null
          purchase_date: string
          reference: string | null
          source: string
          status: string
          subtotal: number | null
          supplier: string
          supplier_id: string | null
          tax_total: number | null
        }
        ComputedFields: never
        Insert: {
          amount: number
          attachment_path?: string | null
          cfo_action_id?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          discount_total?: number | null
          due_date?: string | null
          extraction?: Json | null
          id?: string
          invoice_number?: string | null
          payment_terms?: string | null
          posted_at?: string | null
          purchase_date: string
          reference?: string | null
          source?: string
          status?: string
          subtotal?: number | null
          supplier: string
          supplier_id?: string | null
          tax_total?: number | null
        }
        Update: {
          amount?: number
          attachment_path?: string | null
          cfo_action_id?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          discount_total?: number | null
          due_date?: string | null
          extraction?: Json | null
          id?: string
          invoice_number?: string | null
          payment_terms?: string | null
          posted_at?: string | null
          purchase_date?: string
          reference?: string | null
          source?: string
          status?: string
          subtotal?: number | null
          supplier?: string
          supplier_id?: string | null
          tax_total?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "fin_purchases_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_supplier_balances"
            referencedColumns: ["supplier_id"]
          },
          {
            foreignKeyName: "fin_purchases_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_shipping_cost_adjustments: {
        Row: {
          amount: number
          created_at: string
          effective_total: number
          entry_date: string
          id: string
          note: string | null
          order_id: string
          shipment_id: string | null
          source: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          effective_total: number
          entry_date?: string
          id?: string
          note?: string | null
          order_id: string
          shipment_id?: string | null
          source: string
        }
        Update: {
          amount?: number
          created_at?: string
          effective_total?: number
          entry_date?: string
          id?: string
          note?: string | null
          order_id?: string
          shipment_id?: string | null
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_shipping_cost_adjustments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_cost_adjustments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_cost_adjustments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_cost_adjustments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_cost_adjustments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_cost_adjustments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_shipping_cost_adjustments_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "bosta_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_shipping_loss_entries: {
        Row: {
          amount: number
          created_at: string
          entry_date: string
          id: string
          note: string | null
          order_id: string
          source: string
          target_total: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          entry_date?: string
          id?: string
          note?: string | null
          order_id: string
          source: string
          target_total: number
        }
        Update: {
          amount?: number
          created_at?: string
          entry_date?: string
          id?: string
          note?: string | null
          order_id?: string
          source?: string
          target_total?: number
        }
        Relationships: [
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_shipping_loss_settlements: {
        Row: {
          created_at: string
          note: string | null
          order_id: string
          settled_by: string | null
          settled_on: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          note?: string | null
          order_id: string
          settled_by?: string | null
          settled_on: string
        }
        Update: {
          created_at?: string
          note?: string | null
          order_id?: string
          settled_by?: string | null
          settled_on?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_shipping_loss_settlements_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_settlements_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_settlements_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_settlements_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_settlements_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_settlements_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_supplier_approved_prices: {
        Row: {
          approved_at: string
          cfo_action_id: string | null
          note: string | null
          sku: string
          supplier_id: string
          unit_cost: number
        }
        ComputedFields: never
        Insert: {
          approved_at?: string
          cfo_action_id?: string | null
          note?: string | null
          sku: string
          supplier_id: string
          unit_cost: number
        }
        Update: {
          approved_at?: string
          cfo_action_id?: string | null
          note?: string | null
          sku?: string
          supplier_id?: string
          unit_cost?: number
        }
        Relationships: [
          {
            foreignKeyName: "fin_supplier_approved_prices_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_supplier_balances"
            referencedColumns: ["supplier_id"]
          },
          {
            foreignKeyName: "fin_supplier_approved_prices_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_supplier_credits: {
        Row: {
          amount: number
          created_at: string
          created_by: string | null
          credit_date: string
          id: string
          kind: string
          purchase_id: string | null
          reason: string | null
          reference: string | null
          supplier_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          created_by?: string | null
          credit_date: string
          id?: string
          kind?: string
          purchase_id?: string | null
          reason?: string | null
          reference?: string | null
          supplier_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          created_by?: string | null
          credit_date?: string
          id?: string
          kind?: string
          purchase_id?: string | null
          reason?: string | null
          reference?: string | null
          supplier_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_supplier_credits_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_outstanding_deliveries"
            referencedColumns: ["purchase_id"]
          },
          {
            foreignKeyName: "fin_supplier_credits_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_purchases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_supplier_credits_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_supplier_balances"
            referencedColumns: ["supplier_id"]
          },
          {
            foreignKeyName: "fin_supplier_credits_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_supplier_payments: {
        Row: {
          account_id: string | null
          amount: number
          bank: string | null
          cfo_action_id: string | null
          cheque_number: string | null
          created_at: string
          created_by: string | null
          due_date: string | null
          id: string
          issue_date: string | null
          method: string
          notes: string | null
          payment_date: string | null
          reference: string | null
          status: string
          supplier_id: string
        }
        ComputedFields: never
        Insert: {
          account_id?: string | null
          amount: number
          bank?: string | null
          cfo_action_id?: string | null
          cheque_number?: string | null
          created_at?: string
          created_by?: string | null
          due_date?: string | null
          id?: string
          issue_date?: string | null
          method?: string
          notes?: string | null
          payment_date?: string | null
          reference?: string | null
          status?: string
          supplier_id: string
        }
        Update: {
          account_id?: string | null
          amount?: number
          bank?: string | null
          cfo_action_id?: string | null
          cheque_number?: string | null
          created_at?: string
          created_by?: string | null
          due_date?: string | null
          id?: string
          issue_date?: string | null
          method?: string
          notes?: string | null
          payment_date?: string | null
          reference?: string | null
          status?: string
          supplier_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_supplier_payments_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "fin_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_supplier_payments_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_supplier_balances"
            referencedColumns: ["supplier_id"]
          },
          {
            foreignKeyName: "fin_supplier_payments_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_supplier_size_rules: {
        Row: {
          active: boolean
          approved_at: string
          cfo_action_id: string | null
          from_size: string | null
          id: string
          note: string | null
          product_keyword: string
          sku: string
          supplier_id: string
          to_size: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          approved_at?: string
          cfo_action_id?: string | null
          from_size?: string | null
          id?: string
          note?: string | null
          product_keyword: string
          sku: string
          supplier_id: string
          to_size?: string | null
        }
        Update: {
          active?: boolean
          approved_at?: string
          cfo_action_id?: string | null
          from_size?: string | null
          id?: string
          note?: string | null
          product_keyword?: string
          sku?: string
          supplier_id?: string
          to_size?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "fin_supplier_size_rules_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_supplier_balances"
            referencedColumns: ["supplier_id"]
          },
          {
            foreignKeyName: "fin_supplier_size_rules_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_supplier_sku_map: {
        Row: {
          approved_at: string
          inventory_item_id: string | null
          sku: string
          supplier_id: string
          supplier_key: string
        }
        ComputedFields: never
        Insert: {
          approved_at?: string
          inventory_item_id?: string | null
          sku: string
          supplier_id: string
          supplier_key: string
        }
        Update: {
          approved_at?: string
          inventory_item_id?: string | null
          sku?: string
          supplier_id?: string
          supplier_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_supplier_sku_map_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_supplier_balances"
            referencedColumns: ["supplier_id"]
          },
          {
            foreignKeyName: "fin_supplier_sku_map_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "fin_suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_suppliers: {
        Row: {
          active: boolean
          created_at: string
          id: string
          name: string
          name_ar: string | null
          notes: string | null
          opening_balance: number | null
          opening_date: string | null
          payment_terms_days: number | null
          phone: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          name: string
          name_ar?: string | null
          notes?: string | null
          opening_balance?: number | null
          opening_date?: string | null
          payment_terms_days?: number | null
          phone?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          name?: string
          name_ar?: string | null
          notes?: string | null
          opening_balance?: number | null
          opening_date?: string | null
          payment_terms_days?: number | null
          phone?: string | null
        }
        Relationships: []
      }
      inventory: {
        Row: {
          available_quantity: number | null
          barcode: string | null
          color: string | null
          committed_quantity: number | null
          cost_price: number
          created_at: string
          current_inventory: number
          id: string
          incoming_quantity: number | null
          inventory_item_id: string | null
          is_shopify_stale: boolean
          low_stock_threshold: number
          on_hand_quantity: number | null
          product_images: NonNullable<Json>
          product_name: string
          sale_price: number
          shopify_product_id: string | null
          shopify_product_status: string | null
          shopify_product_type: string | null
          shopify_raw: Json | null
          shopify_synced_at: string | null
          shopify_variant_id: string | null
          size: string | null
          sku: string
          status: string
          unavailable_quantity: number | null
          updated_at: string
          variant_name: string | null
        }
        ComputedFields: never
        Insert: {
          available_quantity?: number | null
          barcode?: string | null
          color?: string | null
          committed_quantity?: number | null
          cost_price?: number
          created_at?: string
          current_inventory?: number
          id?: string
          incoming_quantity?: number | null
          inventory_item_id?: string | null
          is_shopify_stale?: boolean
          low_stock_threshold?: number
          on_hand_quantity?: number | null
          product_images?: NonNullable<Json>
          product_name: string
          sale_price?: number
          shopify_product_id?: string | null
          shopify_product_status?: string | null
          shopify_product_type?: string | null
          shopify_raw?: Json | null
          shopify_synced_at?: string | null
          shopify_variant_id?: string | null
          size?: string | null
          sku: string
          status?: string
          unavailable_quantity?: number | null
          updated_at?: string
          variant_name?: string | null
        }
        Update: {
          available_quantity?: number | null
          barcode?: string | null
          color?: string | null
          committed_quantity?: number | null
          cost_price?: number
          created_at?: string
          current_inventory?: number
          id?: string
          incoming_quantity?: number | null
          inventory_item_id?: string | null
          is_shopify_stale?: boolean
          low_stock_threshold?: number
          on_hand_quantity?: number | null
          product_images?: NonNullable<Json>
          product_name?: string
          sale_price?: number
          shopify_product_id?: string | null
          shopify_product_status?: string | null
          shopify_product_type?: string | null
          shopify_raw?: Json | null
          shopify_synced_at?: string | null
          shopify_variant_id?: string | null
          size?: string | null
          sku?: string
          status?: string
          unavailable_quantity?: number | null
          updated_at?: string
          variant_name?: string | null
        }
        Relationships: []
      }
      inventory_event_log: {
        Row: {
          created_at: string
          event_time: string
          event_type: string
          id: string
          inventory_item_ids: NonNullable<Json>
          last_error: string | null
          order_number: string | null
          processing_duration_ms: number | null
          retry_count: number
          shopify_order_id: string | null
          success: boolean
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_time?: string
          event_type: string
          id?: string
          inventory_item_ids?: NonNullable<Json>
          last_error?: string | null
          order_number?: string | null
          processing_duration_ms?: number | null
          retry_count?: number
          shopify_order_id?: string | null
          success?: boolean
        }
        Update: {
          created_at?: string
          event_time?: string
          event_type?: string
          id?: string
          inventory_item_ids?: NonNullable<Json>
          last_error?: string | null
          order_number?: string | null
          processing_duration_ms?: number | null
          retry_count?: number
          shopify_order_id?: string | null
          success?: boolean
        }
        Relationships: []
      }
      inventory_refresh_queue: {
        Row: {
          attempt_count: number
          created_at: string
          enqueued_at: string
          id: string
          inventory_item_id: string
          last_error: string | null
          processed_at: string | null
          source_event_type: string
          source_order_id: string | null
          source_order_number: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          created_at?: string
          enqueued_at?: string
          id?: string
          inventory_item_id: string
          last_error?: string | null
          processed_at?: string | null
          source_event_type: string
          source_order_id?: string | null
          source_order_number?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          attempt_count?: number
          created_at?: string
          enqueued_at?: string
          id?: string
          inventory_item_id?: string
          last_error?: string | null
          processed_at?: string | null
          source_event_type?: string
          source_order_id?: string | null
          source_order_number?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      migration_logs: {
        Row: {
          created_at: string
          entity: string
          id: string
          message: string | null
          rows_processed: number | null
          source: string
          status: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          entity: string
          id?: string
          message?: string | null
          rows_processed?: number | null
          source: string
          status: string
        }
        Update: {
          created_at?: string
          entity?: string
          id?: string
          message?: string | null
          rows_processed?: number | null
          source?: string
          status?: string
        }
        Relationships: []
      }
      order_activity: {
        Row: {
          action: string
          created_at: string
          details: Json | null
          id: string
          order_id: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          created_at?: string
          details?: Json | null
          id?: string
          order_id: string
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          details?: Json | null
          id?: string
          order_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_activity_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_activity_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_activity_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_activity_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_activity_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_activity_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_archive_events: {
        Row: {
          event: string
          happened_at: string
          order_id: string
          recorded_at: string
          source: string
        }
        ComputedFields: never
        Insert: {
          event: string
          happened_at: string
          order_id: string
          recorded_at?: string
          source?: string
        }
        Update: {
          event?: string
          happened_at?: string
          order_id?: string
          recorded_at?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_archive_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_archive_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_archive_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_archive_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_archive_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_archive_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_cancellations: {
        Row: {
          courier_attempted: boolean | null
          created_at: string
          customer_paid: number
          id: string
          inspected: string
          notes: string | null
          order_id: string
          physically_shipped: boolean
          previous_status: string | null
          previously_confirmed: boolean
          reason: string
          reason_note: string | null
          refund_info: string | null
          return_charge: number
          shipping_charge: number
          shipping_charge_applies: boolean
          stage: string
          user_id: string | null
          user_name: string | null
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
        }
        ComputedFields: never
        Insert: {
          courier_attempted?: boolean | null
          created_at?: string
          customer_paid?: number
          id?: string
          inspected?: string
          notes?: string | null
          order_id: string
          physically_shipped?: boolean
          previous_status?: string | null
          previously_confirmed?: boolean
          reason: string
          reason_note?: string | null
          refund_info?: string | null
          return_charge?: number
          shipping_charge?: number
          shipping_charge_applies?: boolean
          stage: string
          user_id?: string | null
          user_name?: string | null
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
        }
        Update: {
          courier_attempted?: boolean | null
          created_at?: string
          customer_paid?: number
          id?: string
          inspected?: string
          notes?: string | null
          order_id?: string
          physically_shipped?: boolean
          previous_status?: string | null
          previously_confirmed?: boolean
          reason?: string
          reason_note?: string | null
          refund_info?: string | null
          return_charge?: number
          shipping_charge?: number
          shipping_charge_applies?: boolean
          stage?: string
          user_id?: string | null
          user_name?: string | null
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_cancellations_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_cancellations_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_cancellations_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_cancellations_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_cancellations_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_cancellations_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_contact_attempts: {
        Row: {
          attempt_no: number
          callback_at: string | null
          created_at: string
          day_no: number
          id: string
          notes: string | null
          order_id: string
          outcome: string
          user_id: string | null
          user_name: string | null
        }
        ComputedFields: never
        Insert: {
          attempt_no: number
          callback_at?: string | null
          created_at?: string
          day_no: number
          id?: string
          notes?: string | null
          order_id: string
          outcome: string
          user_id?: string | null
          user_name?: string | null
        }
        Update: {
          attempt_no?: number
          callback_at?: string | null
          created_at?: string
          day_no?: number
          id?: string
          notes?: string | null
          order_id?: string
          outcome?: string
          user_id?: string | null
          user_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_contact_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_contact_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_contact_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_contact_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_contact_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_contact_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_followup_notes: {
        Row: {
          body: string
          created_at: string
          followup_id: string
          id: string
          user_id: string | null
          user_name: string | null
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          followup_id: string
          id?: string
          user_id?: string | null
          user_name?: string | null
        }
        Update: {
          body?: string
          created_at?: string
          followup_id?: string
          id?: string
          user_id?: string | null
          user_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_followup_notes_followup_id_fkey"
            columns: ["followup_id"]
            isOneToOne: false
            referencedRelation: "order_followups"
            referencedColumns: ["id"]
          },
        ]
      }
      order_followups: {
        Row: {
          assigned_name: string | null
          assigned_to: string | null
          category: string
          created_at: string
          created_by: string | null
          created_by_name: string | null
          description: string | null
          id: string
          next_followup_at: string | null
          order_id: string
          priority: string
          resolved_at: string | null
          resolved_by: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          assigned_name?: string | null
          assigned_to?: string | null
          category: string
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          description?: string | null
          id?: string
          next_followup_at?: string | null
          order_id: string
          priority?: string
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          assigned_name?: string | null
          assigned_to?: string | null
          category?: string
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          description?: string | null
          id?: string
          next_followup_at?: string | null
          order_id?: string
          priority?: string
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_followups_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_followups_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_followups_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_followups_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_followups_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_followups_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_intake_logs: {
        Row: {
          error_message: string | null
          id: string
          last_retry_at: string | null
          matched_order_id: string | null
          message_id: string | null
          order_number: string | null
          payload_hash: string | null
          raw_payload: Json | null
          received_at: string
          repaired_fields: NonNullable<Json>
          shopify_order_id: string | null
          source: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          error_message?: string | null
          id?: string
          last_retry_at?: string | null
          matched_order_id?: string | null
          message_id?: string | null
          order_number?: string | null
          payload_hash?: string | null
          raw_payload?: Json | null
          received_at?: string
          repaired_fields?: NonNullable<Json>
          shopify_order_id?: string | null
          source?: string | null
          status: string
        }
        Update: {
          error_message?: string | null
          id?: string
          last_retry_at?: string | null
          matched_order_id?: string | null
          message_id?: string | null
          order_number?: string | null
          payload_hash?: string | null
          raw_payload?: Json | null
          received_at?: string
          repaired_fields?: NonNullable<Json>
          shopify_order_id?: string | null
          source?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_intake_logs_matched_order_id_fkey"
            columns: ["matched_order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_intake_logs_matched_order_id_fkey"
            columns: ["matched_order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_intake_logs_matched_order_id_fkey"
            columns: ["matched_order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_intake_logs_matched_order_id_fkey"
            columns: ["matched_order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_intake_logs_matched_order_id_fkey"
            columns: ["matched_order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_intake_logs_matched_order_id_fkey"
            columns: ["matched_order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_items: {
        Row: {
          barcode: string | null
          cogs_quantity: number | null
          color: string | null
          cost_set_at: string | null
          cost_source: string | null
          created_at: string
          id: string
          image_url: string | null
          line_status: string
          order_id: string
          original_quantity: number | null
          product_name: string
          product_type: string | null
          quantity: number
          refunded_quantity: number
          shopify_admin_graphql_api_id: string | null
          shopify_line_item_id: string | null
          shopify_order_id: string | null
          shopify_product_id: string | null
          shopify_variant_id: string | null
          size: string | null
          sku: string
          total_cost: number | null
          total_selling_price: number | null
          unit_cost: number
          unit_selling_price: number
          variant: string | null
        }
        ComputedFields: never
        Insert: {
          barcode?: string | null
          cogs_quantity?: number | null
          color?: string | null
          cost_set_at?: string | null
          cost_source?: string | null
          created_at?: string
          id?: string
          image_url?: string | null
          line_status?: string
          order_id: string
          original_quantity?: number | null
          product_name: string
          product_type?: string | null
          quantity?: number
          refunded_quantity?: number
          shopify_admin_graphql_api_id?: string | null
          shopify_line_item_id?: string | null
          shopify_order_id?: string | null
          shopify_product_id?: string | null
          shopify_variant_id?: string | null
          size?: string | null
          sku: string
          total_cost?: never
          total_selling_price?: never
          unit_cost?: number
          unit_selling_price?: number
          variant?: string | null
        }
        Update: {
          barcode?: string | null
          cogs_quantity?: number | null
          color?: string | null
          cost_set_at?: string | null
          cost_source?: string | null
          created_at?: string
          id?: string
          image_url?: string | null
          line_status?: string
          order_id?: string
          original_quantity?: number | null
          product_name?: string
          product_type?: string | null
          quantity?: number
          refunded_quantity?: number
          shopify_admin_graphql_api_id?: string | null
          shopify_line_item_id?: string | null
          shopify_order_id?: string | null
          shopify_product_id?: string | null
          shopify_variant_id?: string | null
          size?: string | null
          sku?: string
          total_cost?: never
          total_selling_price?: never
          unit_cost?: number
          unit_selling_price?: number
          variant?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_notes: {
        Row: {
          body: string
          created_at: string
          id: string
          order_id: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          id?: string
          order_id: string
          user_id?: string | null
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          order_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_notes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_notes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_notes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_notes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_notes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_notes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_ops: {
        Row: {
          assigned_name: string | null
          assigned_to: string | null
          callback_at: string | null
          confirmed_at: string | null
          confirmed_by: string | null
          needs_cancel_decision: boolean
          order_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          assigned_name?: string | null
          assigned_to?: string | null
          callback_at?: string | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          needs_cancel_decision?: boolean
          order_id: string
          updated_at?: string
        }
        Update: {
          assigned_name?: string | null
          assigned_to?: string | null
          callback_at?: string | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          needs_cancel_decision?: boolean
          order_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_ops_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_ops_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_ops_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_ops_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_ops_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_ops_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_ops_audit: {
        Row: {
          action: string
          after: Json | null
          before: Json | null
          created_at: string
          entity: string
          entity_id: string | null
          id: number
          order_id: string | null
          user_id: string | null
          user_name: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          after?: Json | null
          before?: Json | null
          created_at?: string
          entity: string
          entity_id?: string | null
          id?: number
          order_id?: string | null
          user_id?: string | null
          user_name?: string | null
        }
        Update: {
          action?: string
          after?: Json | null
          before?: Json | null
          created_at?: string
          entity?: string
          entity_id?: string | null
          id?: number
          order_id?: string | null
          user_id?: string | null
          user_name?: string | null
        }
        Relationships: []
      }
      order_ops_settings: {
        Row: {
          attempts_per_day: number
          id: boolean
          max_attempts: number
          min_gap_minutes: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attempts_per_day?: number
          id?: boolean
          max_attempts?: number
          min_gap_minutes?: number
          updated_at?: string
        }
        Update: {
          attempts_per_day?: number
          id?: boolean
          max_attempts?: number
          min_gap_minutes?: number
          updated_at?: string
        }
        Relationships: []
      }
      order_payment_transactions: {
        Row: {
          amount: number
          gateway: string | null
          kind: string
          order_id: string
          parent_transaction_id: string | null
          processed_at: string | null
          shopify_order_id: string
          shopify_transaction_id: string
          status: string
          synced_at: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          gateway?: string | null
          kind: string
          order_id: string
          parent_transaction_id?: string | null
          processed_at?: string | null
          shopify_order_id: string
          shopify_transaction_id: string
          status: string
          synced_at?: string
        }
        Update: {
          amount?: number
          gateway?: string | null
          kind?: string
          order_id?: string
          parent_transaction_id?: string | null
          processed_at?: string | null
          shopify_order_id?: string
          shopify_transaction_id?: string
          status?: string
          synced_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_refunds: {
        Row: {
          amount_pending_or_failed: number
          amount_refunded: number
          created_at: string
          gateways: string[]
          id: string
          line_items: NonNullable<Json>
          note: string | null
          order_id: string
          refund_created_at: string | null
          refund_processed_at: string | null
          refunded_quantity: number
          restocked_quantity: number
          shopify_order_id: string
          shopify_refund_id: string
          synced_at: string
          transaction_ids: string[]
          transactions: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          amount_pending_or_failed?: number
          amount_refunded?: number
          created_at?: string
          gateways?: string[]
          id?: string
          line_items?: NonNullable<Json>
          note?: string | null
          order_id: string
          refund_created_at?: string | null
          refund_processed_at?: string | null
          refunded_quantity?: number
          restocked_quantity?: number
          shopify_order_id: string
          shopify_refund_id: string
          synced_at?: string
          transaction_ids?: string[]
          transactions?: NonNullable<Json>
        }
        Update: {
          amount_pending_or_failed?: number
          amount_refunded?: number
          created_at?: string
          gateways?: string[]
          id?: string
          line_items?: NonNullable<Json>
          note?: string | null
          order_id?: string
          refund_created_at?: string | null
          refund_processed_at?: string | null
          refunded_quantity?: number
          restocked_quantity?: number
          shopify_order_id?: string
          shopify_refund_id?: string
          synced_at?: string
          transaction_ids?: string[]
          transactions?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "order_refunds_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_refunds_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_refunds_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_refunds_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_refunds_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_refunds_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_returns: {
        Row: {
          cancellation_id: string | null
          created_at: string
          created_by: string | null
          created_by_name: string | null
          id: string
          kind: string
          notes: string | null
          order_id: string
          restock_source: string | null
          restocked_at: string | null
          restocked_by: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          cancellation_id?: string | null
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          id?: string
          kind: string
          notes?: string | null
          order_id: string
          restock_source?: string | null
          restocked_at?: string | null
          restocked_by?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          cancellation_id?: string | null
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          id?: string
          kind?: string
          notes?: string | null
          order_id?: string
          restock_source?: string | null
          restocked_at?: string | null
          restocked_by?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_returns_cancellation_id_fkey"
            columns: ["cancellation_id"]
            isOneToOne: false
            referencedRelation: "order_cancellations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_returns_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_returns_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_returns_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_returns_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_returns_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_returns_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      orders: {
        Row: {
          area: string | null
          city: string | null
          collected_at: string | null
          confirm_note: string | null
          confirmation_status: string
          created_at: string
          customer_full_name: string
          customer_id: string | null
          delivered: boolean
          first_archived_at: string | null
          first_archived_source: string | null
          full_address: string | null
          id: string
          internal_notes: string | null
          is_shopify_archived: boolean
          items_cost: number
          label_attachment: string | null
          net_profit: number | null
          order_date: string
          order_number: string
          order_status: string
          original_total_price: number | null
          packaging_cost: number
          payment_gateway: string | null
          payments_synced_at: string | null
          phone: string
          profit: number | null
          refund_status: string
          rto: boolean
          second_phone: string | null
          shipping_company: string | null
          shipping_cost: number
          shipping_notes: string | null
          shopify_archived_at: string | null
          shopify_created_at: string | null
          shopify_order_id: string | null
          shopify_updated_at: string | null
          tags: string[] | null
          total_refunded: number
          total_selling_price: number
          updated_at: string
          uploaded_to_shipping: boolean
        }
        ComputedFields: never
        Insert: {
          area?: string | null
          city?: string | null
          collected_at?: string | null
          confirm_note?: string | null
          confirmation_status?: string
          created_at?: string
          customer_full_name: string
          customer_id?: string | null
          delivered?: boolean
          first_archived_at?: string | null
          first_archived_source?: string | null
          full_address?: string | null
          id?: string
          internal_notes?: string | null
          is_shopify_archived?: boolean
          items_cost?: number
          label_attachment?: string | null
          net_profit?: never
          order_date?: string
          order_number: string
          order_status?: string
          original_total_price?: number | null
          packaging_cost?: number
          payment_gateway?: string | null
          payments_synced_at?: string | null
          phone: string
          profit?: never
          refund_status?: string
          rto?: boolean
          second_phone?: string | null
          shipping_company?: string | null
          shipping_cost?: number
          shipping_notes?: string | null
          shopify_archived_at?: string | null
          shopify_created_at?: string | null
          shopify_order_id?: string | null
          shopify_updated_at?: string | null
          tags?: string[] | null
          total_refunded?: number
          total_selling_price?: number
          updated_at?: string
          uploaded_to_shipping?: boolean
        }
        Update: {
          area?: string | null
          city?: string | null
          collected_at?: string | null
          confirm_note?: string | null
          confirmation_status?: string
          created_at?: string
          customer_full_name?: string
          customer_id?: string | null
          delivered?: boolean
          first_archived_at?: string | null
          first_archived_source?: string | null
          full_address?: string | null
          id?: string
          internal_notes?: string | null
          is_shopify_archived?: boolean
          items_cost?: number
          label_attachment?: string | null
          net_profit?: never
          order_date?: string
          order_number?: string
          order_status?: string
          original_total_price?: number | null
          packaging_cost?: number
          payment_gateway?: string | null
          payments_synced_at?: string | null
          phone?: string
          profit?: never
          refund_status?: string
          rto?: boolean
          second_phone?: string | null
          shipping_company?: string | null
          shipping_cost?: number
          shipping_notes?: string | null
          shopify_archived_at?: string | null
          shopify_created_at?: string | null
          shopify_order_id?: string | null
          shopify_updated_at?: string | null
          tags?: string[] | null
          total_refunded?: number
          total_selling_price?: number
          updated_at?: string
          uploaded_to_shipping?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "orders_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          email: string | null
          full_name: string | null
          id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email?: string | null
          full_name?: string | null
          id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          email?: string | null
          full_name?: string | null
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
      shopify_inventory_items: {
        Row: {
          created_at: string
          id: string
          inventory_item_id: string
          raw: NonNullable<Json>
          sku: string | null
          synced_at: string
          tracked: boolean | null
          unit_cost_amount: number | null
          unit_cost_currency_code: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          inventory_item_id: string
          raw?: NonNullable<Json>
          sku?: string | null
          synced_at?: string
          tracked?: boolean | null
          unit_cost_amount?: number | null
          unit_cost_currency_code?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          inventory_item_id?: string
          raw?: NonNullable<Json>
          sku?: string | null
          synced_at?: string
          tracked?: boolean | null
          unit_cost_amount?: number | null
          unit_cost_currency_code?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      shopify_inventory_levels: {
        Row: {
          available: number | null
          available_quantity: number | null
          committed_quantity: number | null
          created_at: string
          id: string
          incoming_quantity: number | null
          inventory_item_id: string
          on_hand: number | null
          on_hand_quantity: number | null
          raw: NonNullable<Json>
          shopify_location_id: string
          shopify_updated_at: string | null
          unavailable_quantity: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          available?: number | null
          available_quantity?: number | null
          committed_quantity?: number | null
          created_at?: string
          id?: string
          incoming_quantity?: number | null
          inventory_item_id: string
          on_hand?: number | null
          on_hand_quantity?: number | null
          raw?: NonNullable<Json>
          shopify_location_id: string
          shopify_updated_at?: string | null
          unavailable_quantity?: number | null
          updated_at?: string
        }
        Update: {
          available?: number | null
          available_quantity?: number | null
          committed_quantity?: number | null
          created_at?: string
          id?: string
          incoming_quantity?: number | null
          inventory_item_id?: string
          on_hand?: number | null
          on_hand_quantity?: number | null
          raw?: NonNullable<Json>
          shopify_location_id?: string
          shopify_updated_at?: string | null
          unavailable_quantity?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shopify_inventory_levels_inventory_item_id_fkey"
            columns: ["inventory_item_id"]
            isOneToOne: false
            referencedRelation: "shopify_inventory_items"
            referencedColumns: ["inventory_item_id"]
          },
          {
            foreignKeyName: "shopify_inventory_levels_shopify_location_id_fkey"
            columns: ["shopify_location_id"]
            isOneToOne: false
            referencedRelation: "shopify_locations"
            referencedColumns: ["shopify_location_id"]
          },
        ]
      }
      shopify_locations: {
        Row: {
          active: boolean | null
          address: NonNullable<Json>
          created_at: string
          id: string
          name: string
          raw: NonNullable<Json>
          shopify_location_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean | null
          address?: NonNullable<Json>
          created_at?: string
          id?: string
          name: string
          raw?: NonNullable<Json>
          shopify_location_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean | null
          address?: NonNullable<Json>
          created_at?: string
          id?: string
          name?: string
          raw?: NonNullable<Json>
          shopify_location_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      shopify_oauth_states: {
        Row: {
          created_at: string
          expires_at: string
          shop_domain: string
          state: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expires_at?: string
          shop_domain: string
          state: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          shop_domain?: string
          state?: string
        }
        Relationships: []
      }
      shopify_order_sync_failures: {
        Row: {
          attempts: number
          first_failed_at: string
          last_error: string | null
          last_failed_at: string
          order_number: string | null
          resolved_at: string | null
          shopify_order_id: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          first_failed_at?: string
          last_error?: string | null
          last_failed_at?: string
          order_number?: string | null
          resolved_at?: string | null
          shopify_order_id: string
        }
        Update: {
          attempts?: number
          first_failed_at?: string
          last_error?: string | null
          last_failed_at?: string
          order_number?: string | null
          resolved_at?: string | null
          shopify_order_id?: string
        }
        Relationships: []
      }
      shopify_products: {
        Row: {
          created_at: string
          handle: string | null
          id: string
          image: Json | null
          is_shopify_stale: boolean
          last_synced_at: string | null
          product_type: string | null
          raw: NonNullable<Json>
          shopify_created_at: string | null
          shopify_product_id: string
          shopify_updated_at: string | null
          status: string | null
          title: string
          updated_at: string
          vendor: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          handle?: string | null
          id?: string
          image?: Json | null
          is_shopify_stale?: boolean
          last_synced_at?: string | null
          product_type?: string | null
          raw?: NonNullable<Json>
          shopify_created_at?: string | null
          shopify_product_id: string
          shopify_updated_at?: string | null
          status?: string | null
          title: string
          updated_at?: string
          vendor?: string | null
        }
        Update: {
          created_at?: string
          handle?: string | null
          id?: string
          image?: Json | null
          is_shopify_stale?: boolean
          last_synced_at?: string | null
          product_type?: string | null
          raw?: NonNullable<Json>
          shopify_created_at?: string | null
          shopify_product_id?: string
          shopify_updated_at?: string | null
          status?: string | null
          title?: string
          updated_at?: string
          vendor?: string | null
        }
        Relationships: []
      }
      shopify_sku_remaps: {
        Row: {
          created_at: string
          id: string
          inventory_item_id: string | null
          is_active: boolean
          new_sku: string | null
          note: string | null
          old_sku: string
          shopify_variant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          inventory_item_id?: string | null
          is_active?: boolean
          new_sku?: string | null
          note?: string | null
          old_sku: string
          shopify_variant_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          inventory_item_id?: string | null
          is_active?: boolean
          new_sku?: string | null
          note?: string | null
          old_sku?: string
          shopify_variant_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      shopify_sync_runs: {
        Row: {
          created_at: string
          created_count: number
          error_message: string | null
          failed_count: number
          finished_at: string | null
          id: string
          metadata: NonNullable<Json>
          pages_fetched: number
          records_processed: number
          started_at: string
          status: string
          sync_type: string
          updated_count: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_count?: number
          error_message?: string | null
          failed_count?: number
          finished_at?: string | null
          id?: string
          metadata?: NonNullable<Json>
          pages_fetched?: number
          records_processed?: number
          started_at?: string
          status: string
          sync_type: string
          updated_count?: number
        }
        Update: {
          created_at?: string
          created_count?: number
          error_message?: string | null
          failed_count?: number
          finished_at?: string | null
          id?: string
          metadata?: NonNullable<Json>
          pages_fetched?: number
          records_processed?: number
          started_at?: string
          status?: string
          sync_type?: string
          updated_count?: number
        }
        Relationships: []
      }
      shopify_sync_settings: {
        Row: {
          access_token: string | null
          granted_scopes: string[] | null
          id: number
          install_status: string | null
          installed_at: string | null
          last_connection_test_at: string | null
          last_connection_test_error: string | null
          last_connection_test_status: string | null
          last_error: string | null
          last_orders_imported: number | null
          last_orders_sync_cursor: string | null
          last_orders_updated: number | null
          last_successful_orders_sync_at: string | null
          last_sync_at: string | null
          last_sync_mode: string | null
          last_sync_status: string | null
          last_test_at: string | null
          last_test_message: string | null
          last_test_ok: boolean | null
          oauth_state_expires_at: string | null
          oauth_state_hash: string | null
          shop_domain: string | null
          store_url: string | null
          token_stored: boolean
          updated_at: string
          webhook_endpoint: string | null
        }
        ComputedFields: never
        Insert: {
          access_token?: string | null
          granted_scopes?: string[] | null
          id?: number
          install_status?: string | null
          installed_at?: string | null
          last_connection_test_at?: string | null
          last_connection_test_error?: string | null
          last_connection_test_status?: string | null
          last_error?: string | null
          last_orders_imported?: number | null
          last_orders_sync_cursor?: string | null
          last_orders_updated?: number | null
          last_successful_orders_sync_at?: string | null
          last_sync_at?: string | null
          last_sync_mode?: string | null
          last_sync_status?: string | null
          last_test_at?: string | null
          last_test_message?: string | null
          last_test_ok?: boolean | null
          oauth_state_expires_at?: string | null
          oauth_state_hash?: string | null
          shop_domain?: string | null
          store_url?: string | null
          token_stored?: boolean
          updated_at?: string
          webhook_endpoint?: string | null
        }
        Update: {
          access_token?: string | null
          granted_scopes?: string[] | null
          id?: number
          install_status?: string | null
          installed_at?: string | null
          last_connection_test_at?: string | null
          last_connection_test_error?: string | null
          last_connection_test_status?: string | null
          last_error?: string | null
          last_orders_imported?: number | null
          last_orders_sync_cursor?: string | null
          last_orders_updated?: number | null
          last_successful_orders_sync_at?: string | null
          last_sync_at?: string | null
          last_sync_mode?: string | null
          last_sync_status?: string | null
          last_test_at?: string | null
          last_test_message?: string | null
          last_test_ok?: boolean | null
          oauth_state_expires_at?: string | null
          oauth_state_hash?: string | null
          shop_domain?: string | null
          store_url?: string | null
          token_stored?: boolean
          updated_at?: string
          webhook_endpoint?: string | null
        }
        Relationships: []
      }
      shopify_variants: {
        Row: {
          barcode: string | null
          compare_at_price: number | null
          created_at: string
          id: string
          inventory_item_id: string | null
          inventory_quantity: number | null
          is_shopify_stale: boolean
          last_synced_at: string | null
          option1: string | null
          option2: string | null
          option3: string | null
          options: NonNullable<Json>
          price: number | null
          raw: NonNullable<Json>
          shopify_created_at: string | null
          shopify_product_id: string
          shopify_updated_at: string | null
          shopify_variant_id: string
          sku: string | null
          title: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          barcode?: string | null
          compare_at_price?: number | null
          created_at?: string
          id?: string
          inventory_item_id?: string | null
          inventory_quantity?: number | null
          is_shopify_stale?: boolean
          last_synced_at?: string | null
          option1?: string | null
          option2?: string | null
          option3?: string | null
          options?: NonNullable<Json>
          price?: number | null
          raw?: NonNullable<Json>
          shopify_created_at?: string | null
          shopify_product_id: string
          shopify_updated_at?: string | null
          shopify_variant_id: string
          sku?: string | null
          title?: string | null
          updated_at?: string
        }
        Update: {
          barcode?: string | null
          compare_at_price?: number | null
          created_at?: string
          id?: string
          inventory_item_id?: string | null
          inventory_quantity?: number | null
          is_shopify_stale?: boolean
          last_synced_at?: string | null
          option1?: string | null
          option2?: string | null
          option3?: string | null
          options?: NonNullable<Json>
          price?: number | null
          raw?: NonNullable<Json>
          shopify_created_at?: string | null
          shopify_product_id?: string
          shopify_updated_at?: string | null
          shopify_variant_id?: string
          sku?: string | null
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shopify_variants_shopify_product_id_fkey"
            columns: ["shopify_product_id"]
            isOneToOne: false
            referencedRelation: "shopify_products"
            referencedColumns: ["shopify_product_id"]
          },
        ]
      }
      shopify_webhook_deliveries: {
        Row: {
          received_at: string
          shopify_order_id: string | null
          topic: string | null
          webhook_id: string
        }
        ComputedFields: never
        Insert: {
          received_at?: string
          shopify_order_id?: string | null
          topic?: string | null
          webhook_id: string
        }
        Update: {
          received_at?: string
          shopify_order_id?: string | null
          topic?: string | null
          webhook_id?: string
        }
        Relationships: []
      }
      sync_leases: {
        Row: {
          expires_at: string
          holder: string
          lease_key: string
        }
        ComputedFields: never
        Insert: {
          expires_at: string
          holder: string
          lease_key: string
        }
        Update: {
          expires_at?: string
          holder?: string
          lease_key?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      bosta_collection_lines: {
        Row: {
          bosta_cod: number | null
          bosta_delivery_id: string | null
          cashout_amount: number | null
          cashout_date: string | null
          cashout_ref: string | null
          category: string | null
          cod: number | null
          cod_differs_from_order: boolean | null
          cod_due: number | null
          collected_in_cash_earlier: number | null
          collection_status: string | null
          created_in_bosta_at: string | null
          customer_full_name: string | null
          deducted_in_cash_earlier: number | null
          deposited_at: string | null
          deposited_date: string | null
          detail_checked_at: string | null
          exception_code: number | null
          expected_net: number | null
          expected_source: string | null
          expense_status: string | null
          fee: number | null
          fee_breakdown: Json | null
          fee_final: boolean | null
          first_archived_at: string | null
          in_window: boolean | null
          kind: string | null
          match_note: string | null
          match_status: string | null
          needs_cod_review: boolean | null
          online_amount: number | null
          online_paid: boolean | null
          order_id: string | null
          order_number: string | null
          order_status: string | null
          paid_direct_at: string | null
          payment_gateway: string | null
          payment_method: string | null
          payment_status: string | null
          receipt_difference: number | null
          receipt_id: string | null
          received_amount: number | null
          received_date: string | null
          scope: string | null
          settlement_status: string | null
          shipment_id: string | null
          state: number | null
          terminal_at: string | null
          terminal_date: string | null
          total_selling_price: number | null
          tracking_number: string | null
          transfer_ref: string | null
          type_code: number | null
          updated_at: string | null
          wallet_net: number | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_deliveries_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "bosta_shipments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "bosta_receipt_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "bosta_receipts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "fin_bosta_cod_reversals"
            referencedColumns: ["receipt_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "fin_bosta_fee_offsets"
            referencedColumns: ["receipt_id"]
          },
        ]
      }
      bosta_line_core: {
        Row: {
          bosta_cod: number | null
          bosta_delivery_id: string | null
          cashout_amount: number | null
          cashout_date: string | null
          cashout_ref: string | null
          category: string | null
          cod: number | null
          cod_differs_from_order: boolean | null
          cod_due: number | null
          created_in_bosta_at: string | null
          customer_full_name: string | null
          deposited_at: string | null
          deposited_date: string | null
          detail_checked_at: string | null
          exception_code: number | null
          expected_net: number | null
          expected_source: string | null
          fee: number | null
          fee_breakdown: Json | null
          fee_final: boolean | null
          first_archived_at: string | null
          in_window: boolean | null
          kind: string | null
          match_note: string | null
          match_status: string | null
          needs_cod_review: boolean | null
          online_amount: number | null
          online_paid: boolean | null
          order_id: string | null
          order_number: string | null
          order_status: string | null
          paid_direct_at: string | null
          payment_gateway: string | null
          payment_method: string | null
          payment_status: string | null
          scope: string | null
          scope_at_close: string | null
          shipment_id: string | null
          state: number | null
          terminal_at: string | null
          terminal_date: string | null
          total_selling_price: number | null
          tracking_number: string | null
          type_code: number | null
          updated_at: string | null
          wallet_net: number | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_deliveries_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "bosta_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      bosta_payout_summary: {
        Row: {
          balance_impact: number | null
          bosta_amount: number | null
          cod_orders: number | null
          confirmed_by_name: string | null
          description: string | null
          difference: number | null
          expected_after_charges: number | null
          expected_transfer: number | null
          fees_cod: number | null
          fees_final: boolean | null
          fees_other: number | null
          gross_cod: number | null
          lines: number | null
          open_lines: number | null
          other_charges: number | null
          payout_date: string | null
          previously_collected: number | null
          previously_deducted: number | null
          ready_to_confirm: boolean | null
          receipt_id: string | null
          received_amount: number | null
          received_date: string | null
          reconciliation_adjustment: number | null
          reference: string | null
          report_consistent: boolean | null
          report_fetched_at: string | null
          report_parts: Json | null
          report_shipments_complete: boolean | null
          report_source: string | null
          reported_amount: number | null
          reported_charges_net: number | null
          reported_collected: number | null
          reported_date: string | null
          reported_fees: number | null
          reported_gap: number | null
          reported_other_charges: number | null
          reported_other_credits: number | null
          reported_pickup_fees: number | null
          status: string | null
          unmatched_lines: number | null
          window_lines: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      bosta_receipt_orders: {
        Row: {
          cod: number | null
          order_id: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_deliveries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      bosta_receipt_summary: {
        Row: {
          account_id: string | null
          account_name: string | null
          cash_amount: number | null
          cash_txn_id: string | null
          cfo_action_id: string | null
          confirmed_at: string | null
          confirmed_by: string | null
          confirmed_by_name: string | null
          difference: number | null
          expected_at_confirm: number | null
          expected_now: number | null
          expense_id: string | null
          fees_final: boolean | null
          id: string | null
          idem_key: string | null
          notes: string | null
          orders: number | null
          other_charges: number | null
          other_charges_note: string | null
          payout_ref: string | null
          previous_portion: number | null
          previously_collected: number | null
          previously_deducted: number | null
          received_amount: number | null
          received_date: string | null
          transfer_ref: string | null
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          voided_by_name: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "bosta_receipts_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "fin_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipts_cash_txn_id_fkey"
            columns: ["cash_txn_id"]
            isOneToOne: false
            referencedRelation: "fin_cash_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bosta_receipts_cash_txn_id_fkey"
            columns: ["cash_txn_id"]
            isOneToOne: false
            referencedRelation: "fin_possible_duplicate_movements"
            referencedColumns: ["duplicate_of"]
          },
          {
            foreignKeyName: "bosta_receipts_cash_txn_id_fkey"
            columns: ["cash_txn_id"]
            isOneToOne: false
            referencedRelation: "fin_possible_duplicate_movements"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_bosta_cod_reversals: {
        Row: {
          amount: number | null
          entry_date: string | null
          order_id: string | null
          payout_ref: string | null
          receipt_id: string | null
          recognised_on: string | null
          ref: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "bosta_receipt_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_bosta_fee_offsets: {
        Row: {
          amount: number | null
          deducted_on: string | null
          entry_date: string | null
          order_id: string | null
          payout_ref: string | null
          receipt_id: string | null
          ref: string | null
          source: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_cancellation_shipping_losses: {
        Row: {
          id: string | null
          loss_date: string | null
          order_id: string | null
          order_number: string | null
          reason: string | null
          return_charge: number | null
          shipping_charge: number | null
          source: string | null
          total_loss: number | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "fin_shipping_loss_entries_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_cancelled_shipping_loss_orders: {
        Row: {
          actual_shipping_cost: number | null
          bosta_cost_status: string | null
          bosta_return_charge: number | null
          cancellation_reason: string | null
          cost_source: string | null
          customer_full_name: string | null
          first_recognised: string | null
          last_change: string | null
          loss: number | null
          order_id: string | null
          order_number: string | null
          order_status: string | null
          settled_on: string | null
          tracking_number: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_cash_ledger: {
        Row: {
          account: string | null
          account_id: string | null
          amount: number | null
          balance_after: number | null
          description: string | null
          entry_date: string | null
          order_id: string | null
          order_number: string | null
          ref: string | null
          seq: number | null
          source: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_collected_payments: {
        Row: {
          amount: number | null
          gateway: string | null
          order_id: string | null
          processed_at: string | null
          shopify_transaction_id: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_cancelled_shipping_loss_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_collection_review"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_kashier_orders"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "fin_order_facts"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "order_ops_queue"
            referencedColumns: ["order_id"]
          },
          {
            foreignKeyName: "order_payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_collection_review: {
        Row: {
          first_archived_at: string | null
          first_archived_source: string | null
          flags: string[] | null
          net_collected: number | null
          order_date: string | null
          order_id: string | null
          order_number: string | null
          order_value: number | null
          paid: number | null
          payments: number | null
          refunded_after_payment: number | null
          shopify_archived_at: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_collections: {
        Row: {
          basis: string | null
          channel: string | null
          collected_date: string | null
          collection_status: string | null
          fees: number | null
          gross: number | null
          net: number | null
          order_date: string | null
          order_id: string | null
          order_number: string | null
          shipping: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_kashier_orders: {
        Row: {
          amount_paid: number | null
          collection_status: string | null
          expected_payout_date: string | null
          fee: number | null
          fee_vat: number | null
          net: number | null
          order_id: string | null
          order_number: string | null
          order_status: string | null
          paid_date: string | null
          refund_status: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_kashier_settlements: {
        Row: {
          difference: number | null
          expected_transfer: number | null
          fee_vat: number | null
          fees: number | null
          gross: number | null
          orders: number | null
          payout_date: string | null
          received: number | null
          status: string | null
          transfer_fee: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_ledger: {
        Row: {
          amount: number | null
          basis: string | null
          category: string | null
          entry_date: string | null
          is_estimate: boolean | null
          order_id: string | null
          ref: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_order_facts: {
        Row: {
          cogs: number | null
          cogs_quality: string | null
          collected_at: string | null
          first_refund_at: string | null
          gateway_fee_estimate: number | null
          gross_sales: number | null
          is_cancelled: boolean | null
          lines: number | null
          lines_cost_estimated: number | null
          lines_cost_unverified: number | null
          lines_missing_cost: number | null
          lines_unmatched: number | null
          order_date: string | null
          order_id: string | null
          order_number: string | null
          order_status: string | null
          packaging_cost: number | null
          payment_gateway: string | null
          refund_status: string | null
          refunds_money: number | null
          refunds_pending_or_failed: number | null
          refunds_store_credit: number | null
          refunds_without_items: number | null
          shipping_cost: number | null
          shipping_is_default_estimate: boolean | null
          shopify_current_total: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_order_financial_events: {
        Row: {
          amount: number | null
          event: string | null
          happened_at: string | null
          note: string | null
          order_id: string | null
          order_number: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_order_legacy_cod: {
        Row: {
          basis: string | null
          entry_date: string | null
          gross: number | null
          order_id: string | null
          ref: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_order_shipping_deductions: {
        Row: {
          amount: number | null
          entry_date: string | null
          order_id: string | null
          ref: string | null
          source: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_outstanding_deliveries: {
        Row: {
          invoice_number: string | null
          invoiced: number | null
          outstanding: number | null
          purchase_date: string | null
          purchase_id: string | null
          received: number | null
          sku: string | null
          supplier: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_payables: {
        Row: {
          amount: number | null
          due_date: string | null
          kind: string | null
          outstanding: number | null
          paid: number | null
          purchase_date: string | null
          purchase_id: string | null
          supplier: string | null
          supplier_id: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_possible_duplicate_movements: {
        Row: {
          account_id: string | null
          amount: number | null
          category: string | null
          description: string | null
          duplicate_of: string | null
          id: string | null
          other_date: string | null
          txn_date: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "fin_cash_transactions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "fin_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_purchase_cost_history: {
        Row: {
          invoice_number: string | null
          previous_unit_cost: number | null
          purchase_date: string | null
          quantity: number | null
          sku: string | null
          supplier: string | null
          unit_cost: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_purchase_line_receipts: {
        Row: {
          invoiced: number | null
          purchase_id: string | null
          purchase_line_id: string | null
          received: number | null
          sku: string | null
        }
        ComputedFields: never
        Insert: {
          invoiced?: number | null
          purchase_id?: string | null
          purchase_line_id?: string | null
          received?: never
          sku?: string | null
        }
        Update: {
          invoiced?: number | null
          purchase_id?: string | null
          purchase_line_id?: string | null
          received?: never
          sku?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "fin_purchase_lines_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_outstanding_deliveries"
            referencedColumns: ["purchase_id"]
          },
          {
            foreignKeyName: "fin_purchase_lines_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "fin_purchases"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_receivables: {
        Row: {
          channel: string | null
          collection_status: string | null
          expected: number | null
          order_date: string | null
          order_id: string | null
          order_number: string | null
          order_status: string | null
          outstanding: number | null
          received: number | null
          shopify_archived: boolean | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_supplier_balances: {
        Row: {
          active: boolean | null
          balance_owed: number | null
          cash_obligations: number | null
          cheques_and_scheduled: number | null
          credits: number | null
          invoices: number | null
          name: string | null
          name_ar: string | null
          next_due: string | null
          opening_balance: number | null
          opening_recorded: boolean | null
          overdue: number | null
          paid: number | null
          supplier_id: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean | null
          balance_owed?: never
          cash_obligations?: never
          cheques_and_scheduled?: never
          credits?: never
          invoices?: never
          name?: string | null
          name_ar?: string | null
          next_due?: never
          opening_balance?: number | null
          opening_recorded?: never
          overdue?: never
          paid?: never
          supplier_id?: string | null
        }
        Update: {
          active?: boolean | null
          balance_owed?: never
          cash_obligations?: never
          cheques_and_scheduled?: never
          credits?: never
          invoices?: never
          name?: string | null
          name_ar?: string | null
          next_due?: never
          opening_balance?: number | null
          opening_recorded?: never
          overdue?: never
          paid?: never
          supplier_id?: string | null
        }
        Relationships: []
      }
      fin_supplier_obligations: {
        Row: {
          amount: number | null
          due_date: string | null
          kind: string | null
          ref: string | null
          ref_id: string | null
          supplier: string | null
          supplier_id: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_supplier_open_items: {
        Row: {
          amount: number | null
          doc_date: string | null
          due_date: string | null
          invoice_number: string | null
          kind: string | null
          open_amount: number | null
          purchase_id: string | null
          supplier: string | null
          supplier_id: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      fin_supplier_statement: {
        Row: {
          credit: number | null
          debit: number | null
          entry_date: string | null
          kind: string | null
          ref: string | null
          running_balance: number | null
          seq: number | null
          status: string | null
          supplier_id: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      order_ops_queue: {
        Row: {
          area: string | null
          assigned_name: string | null
          assigned_to: string | null
          attempts: number | null
          attempts_per_day: number | null
          attempts_today: number | null
          callback_at: string | null
          cancel_reason: string | null
          cancel_stage: string | null
          city: string | null
          confirmation_status: string | null
          created_at: string | null
          customer_full_name: string | null
          in_confirmation: boolean | null
          in_shipping: boolean | null
          is_confirmed: boolean | null
          last_at: string | null
          last_by: string | null
          last_notes: string | null
          last_outcome: string | null
          max_attempts: number | null
          min_gap_minutes: number | null
          needs_cancel_decision: boolean | null
          next_contact_at: string | null
          open_followups: number | null
          order_date: string | null
          order_id: string | null
          order_number: string | null
          order_status: string | null
          overdue_followups: number | null
          payment_gateway: string | null
          phone: string | null
          remaining_attempts: number | null
          second_phone: string | null
          shipping_company: string | null
          shopify_created_at: string | null
          total_selling_price: number | null
          urgent_followups: number | null
        }
        ComputedFields: never
        Relationships: []
      }
      order_sync_health: {
        Row: {
          checkpoint: string | null
          last_clean_run_at: string | null
          last_run_at: string | null
          newest_order_at: string | null
          open_failures: number | null
          parked_failures: number | null
          sync_running_until: string | null
          unmatched_lines: number | null
        }
        ComputedFields: never
        Relationships: []
      }
    }
    Functions: {
      bosta_apply_cost: {
        Args: {
          p_return: number
          p_shipment: string
          p_shipping: number
          p_source: string
        }
        Returns: Json
      }
      bosta_claim: {
        Args: { p_order: string; p_user: string; p_user_name: string }
        Returns: Json
      }
      bosta_collections_summary: {
        Args: { p_from?: string; p_to?: string }
        Returns: Json
      }
      bosta_confirm_receipt: { Args: { p: Json }; Returns: Json }
      bosta_mark_paid_direct: {
        Args: { p_note?: string; p_tracking: string }
        Returns: Json
      }
      bosta_mark_result: {
        Args: {
          p_delivery_id: string
          p_error: string
          p_id: string
          p_request: Json
          p_response: Json
          p_status: string
          p_tracking: string
        }
        Returns: undefined
      }
      bosta_order_cod: { Args: { p_order: string }; Returns: number }
      bosta_receipt_preview: {
        Args: {
          p_account: string
          p_amount: number
          p_date: string
          p_other_charges?: number
          p_payout_ref: string
          p_trackings: string[]
        }
        Returns: Json
      }
      bosta_record_event: {
        Args: { p: Json; p_source?: string }
        Returns: Json
      }
      bosta_record_pickup_fee: { Args: { p: Json }; Returns: Json }
      bosta_record_transfer_report: { Args: { p: Json }; Returns: Json }
      bosta_void_receipt: {
        Args: { p_id: string; p_reason: string }
        Returns: Json
      }
      can_finance: { Args: { _uid: string }; Returns: boolean }
      can_ops: { Args: { _uid: string }; Returns: boolean }
      can_shipping: { Args: { _uid: string }; Returns: boolean }
      can_write: { Args: { _uid: string }; Returns: boolean }
      claim_sync_lease: {
        Args: { p_holder: string; p_key: string; p_seconds: number }
        Returns: boolean
      }
      fin_add_business_days: { Args: { d: string; n: number }; Returns: string }
      fin_alerts: {
        Args: Record<PropertyKey, never>
        Returns: {
          code: string
          count: number
          details: Json
          impact: number
          severity: string
          title_ar: string
          title_en: string
        }[]
      }
      fin_audit_findings: {
        Args: Record<PropertyKey, never>
        Returns: {
          amount: number
          check_code: string
          details: Json
          entity: string
          entity_ref: string
          severity: string
        }[]
      }
      fin_cash_flow_monthly: {
        Args: { p_months?: number }
        Returns: {
          inflow: number
          month: string
          net: number
          outflow: number
          transactions: number
        }[]
      }
      fin_cash_position: { Args: Record<PropertyKey, never>; Returns: Json }
      fin_collections_monthly: {
        Args: { p_months?: number }
        Returns: {
          collected: number
          kashier_unconfirmed: number
          month: string
        }[]
      }
      fin_collections_summary: {
        Args: { p_from: string; p_to: string }
        Returns: Json
      }
      fin_daily_briefing: { Args: Record<PropertyKey, never>; Returns: Json }
      fin_data_quality: { Args: Record<PropertyKey, never>; Returns: Json }
      fin_delivered_sales: {
        Args: { p_from: string; p_to: string }
        Returns: number
      }
      fin_forecast: { Args: { p_months?: number }; Returns: Json }
      fin_inventory_valuation: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      fin_last_purchase_price: {
        Args: { p_exclude?: string; p_sku: string; p_supplier_id?: string }
        Returns: {
          invoice_number: string
          purchase_date: string
          supplier: string
          unit_cost: number
        }[]
      }
      fin_monitor_run: { Args: Record<PropertyKey, never>; Returns: Json }
      fin_net_sales: { Args: { p_from: string; p_to: string }; Returns: number }
      fin_payroll_month: {
        Args: { p_month: string }
        Returns: {
          amount: number
          basis_month: string
          basis_net_sales: number
          employee_id: string
          locked: boolean
          name: string
          pay_basis: string
          pay_rate: number
          role: string
          sort_order: number
        }[]
      }
      fin_payroll_month_live: {
        Args: { p_month: string }
        Returns: {
          amount: number
          basis_amount: number
          basis_month: string
          employee_id: string
        }[]
      }
      fin_payroll_period: {
        Args: { p_from: string; p_to: string }
        Returns: number
      }
      fin_payroll_snapshot: { Args: Record<PropertyKey, never>; Returns: Json }
      fin_payroll_total: { Args: { p_month: string }; Returns: number }
      fin_period_summary: {
        Args: { p_from: string; p_to: string }
        Returns: Json
      }
      fin_product_performance: {
        Args: { p_from: string; p_to: string }
        Returns: {
          avg_price: number
          category: string
          cogs: number
          color: string
          contribution: number
          cost_quality: string
          days_of_cover: number
          discount_pct: number
          gross_margin: number
          gross_profit: number
          list_price: number
          on_hand: number
          product: string
          revenue: number
          size: string
          sku: string
          stock_value_replacement: number
          suggested_reorder: number
          turnover_annual: number
          unit_cost_now: number
          units: number
          units_90d: number
        }[]
      }
      fin_recon_suggestions: {
        Args: Record<PropertyKey, never>
        Returns: {
          amount: number
          channel: string
          order_date: string
          order_id: string
          order_number: string
          outstanding: number
          score: number
          transaction_id: string
          txn_date: string
        }[]
      }
      fin_shipping_loss_settle: {
        Args: { p_date: string; p_note: string; p_orders: string[] }
        Returns: number
      }
      fin_shipping_loss_target: {
        Args: { p_order: string }
        Returns: {
          pending: boolean
          return_charge: number
          shipping: number
          source: string
          total: number
        }[]
      }
      fin_supplier_reminders: {
        Args: Record<PropertyKey, never>
        Returns: {
          amount: number
          days_left: number
          due_date: string
          kind: string
          level: string
          ref: string
          supplier: string
        }[]
      }
      fin_sync_prepaid_shipping: { Args: { p_order: string }; Returns: number }
      fin_sync_shipping_loss: {
        Args: { p_note?: string; p_order: string }
        Returns: number
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      ops_log_order_change: {
        Args: {
          p_action: string
          p_after: Json
          p_before: Json
          p_order: string
        }
        Returns: undefined
      }
      ops_require_write: { Args: Record<PropertyKey, never>; Returns: string }
      ops_staff: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          name: string
        }[]
      }
      ops_user_name: { Args: { p_uid: string }; Returns: string }
      order_assign: {
        Args: { p_order: string; p_user: string }
        Returns: undefined
      }
      order_cancel: { Args: { p: Json; p_order: string }; Returns: string }
      order_cancel_void: {
        Args: { p_id: string; p_reason: string }
        Returns: undefined
      }
      order_cancellation_report: {
        Args: {
          p_city?: string
          p_from: string
          p_reason?: string
          p_shipping_company?: string
          p_sku?: string
          p_to: string
          p_user?: string
        }
        Returns: Json
      }
      order_followup_create: {
        Args: {
          p_assigned_to?: string
          p_category: string
          p_description: string
          p_next_at?: string
          p_order: string
          p_priority?: string
        }
        Returns: string
      }
      order_followup_update: {
        Args: {
          p_assigned_to?: string
          p_clear_assignee?: boolean
          p_clear_next?: boolean
          p_id: string
          p_next_at?: string
          p_note?: string
          p_priority?: string
          p_status?: string
        }
        Returns: undefined
      }
      order_ops_dashboard: { Args: Record<PropertyKey, never>; Returns: Json }
      order_record_call: {
        Args: {
          p_callback_at?: string
          p_expected_attempt: number
          p_notes?: string
          p_order: string
          p_outcome: string
        }
        Returns: Json
      }
      order_return_create: {
        Args: { p_kind: string; p_notes: string; p_order: string }
        Returns: string
      }
      order_return_mark_restocked: {
        Args: { p_id: string }
        Returns: undefined
      }
      order_return_update: {
        Args: { p_id: string; p_note?: string; p_status: string }
        Returns: undefined
      }
      release_sync_lease: {
        Args: { p_holder: string; p_key: string }
        Returns: undefined
      }
      verify_order_sync_secret: { Args: { p_secret: string }; Returns: boolean }
    }
    Enums: {
      app_role: "admin" | "operations" | "finance" | "shipping" | "viewer"
    }
    CompositeTypes: {
      [_ in never]: never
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
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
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
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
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
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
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
  public: {
    Enums: {
      app_role: ["admin", "operations", "finance", "shipping", "viewer"],
    },
  },
} as const
