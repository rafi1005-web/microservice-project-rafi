# Potongan di client yang memanggil product-service: teruskan X-Request-Id.
#
#     response = session.get(
#         f"{PRODUCT_SERVICE_URL}/products/{product_id}",
#         headers=propagation_headers(),  # ID request ikut ke product-service
#         timeout=1,
#     )
#
# dengan: from observability import propagation_headers
