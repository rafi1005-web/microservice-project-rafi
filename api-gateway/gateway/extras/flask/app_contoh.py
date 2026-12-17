# Contoh pemakaian di review-service (Flask).
from flask import Flask, jsonify

from observability import install
from product_client import ProductServiceUnavailable, product_exists

app = Flask(__name__)
log = install(app, "review-service")


@app.post("/reviews/check/<int:product_id>")
def check(product_id):
    if not product_exists(product_id):
        return jsonify(message="Produk tidak ditemukan"), 404
    return jsonify(message="Produk ada"), 200


@app.errorhandler(ProductServiceUnavailable)
def product_down(error):
    # Kegagalan penting dicatat di sini, dengan request ID otomatis.
    log.warning("product-service bermasalah", extra={"fields": {"upstream": "product-service", "reason": str(error)}})
    return jsonify(message="product-service sedang bermasalah"), 503
