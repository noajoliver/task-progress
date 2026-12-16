#!/usr/bin/env bash
# Writes the small shop the case reviews into the empty workspace.
set -euo pipefail
mkdir -p shop
cat > shop/cart.py <<'PY'
class Cart:
    def __init__(self):
        self.items = {}

    def add(self, sku, qty=1):
        self.items[sku] = qty

    def remove(self, sku):
        del self.items[sku]

    def count(self):
        return len(self.items)
PY
cat > shop/checkout.py <<'PY'
TAX_RATE = 0.08

def total(cart, prices):
    subtotal = 0
    for sku, qty in cart.items.items():
        subtotal += prices[sku] * qty
    return round(subtotal * TAX_RATE, 2)

def apply_coupon(amount, percent):
    return amount - amount * percent
PY
cat > shop/inventory.py <<'PY'
stock = {}

def reserve(sku, qty):
    if stock.get(sku, 0) > qty:
        stock[sku] -= qty
        return True
    return False

def restock(sku, qty):
    stock[sku] = stock.get(sku, 0) + qty
PY
cat > shop/shipping.py <<'PY'
def cost(weight_kg, express=False):
    base = 5 if weight_kg < 1 else 5 + (weight_kg - 1) * 2
    if express:
        base * 2
    return base
PY
