use toolkit/usdcx_sale.{Tier, capacity, cost}

const tiers =
  [
    Tier { capacity: 10, price: 1_000_000 },
    Tier { capacity: 10, price: 2_000_000 },
  ]

test quote_crosses_price_tiers() {
  cost(tiers, 0, 12) == 14_000_000
}

test quote_starts_at_the_next_tier_after_boundary() {
  cost(tiers, 10, 2) == 4_000_000
}

test quote_prices_only_the_remaining_cap() {
  capacity(tiers) == 20 && cost(tiers, 18, 2) == 4_000_000
}
